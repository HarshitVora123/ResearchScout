"""Background Neo4j indexing, kept independent from vector embeddings."""

import asyncio
from uuid import UUID

import structlog
from sqlalchemy import select

from app.workers.celery_app import celery_app

logger = structlog.get_logger(__name__)


@celery_app.task(
    name="app.workers.graph_worker.index_opportunity_graph",
    bind=True,
    max_retries=5,
    queue="default",
)
def index_opportunity_graph(self, opportunity_id: str) -> dict:
    """Upsert one committed PostgreSQL opportunity into Neo4j."""
    try:
        return asyncio.run(_async_index_opportunity_graph(opportunity_id))
    except Exception as exc:
        logger.warning(
            "graph_index_retrying",
            opp_id=opportunity_id,
            retry=self.request.retries,
            error=str(exc),
        )
        raise self.retry(exc=exc, countdown=min(30 * (2**self.request.retries), 900)) from exc


async def _async_index_opportunity_graph(opportunity_id: str) -> dict:
    """Read the canonical opportunity record, then idempotently index its graph facts."""
    from app.agents.knowledge.kg_builder_agent import KGBuilderAgent
    from app.core.database import async_session_factory
    from app.models.db.opportunity import Opportunity
    from app.models.schemas.opportunity import ExtractedOpportunity

    parsed_id = UUID(opportunity_id)
    async with async_session_factory() as db:
        result = await db.execute(select(Opportunity).where(Opportunity.id == parsed_id))
        opportunity = result.scalar_one_or_none()
        if opportunity is None:
            logger.info("graph_index_opportunity_missing", opp_id=opportunity_id)
            return {"opp_id": opportunity_id, "status": "not_found"}

        extracted = ExtractedOpportunity(
            title=opportunity.title,
            organization=opportunity.organization,
            opportunity_type=opportunity.opportunity_type,
            application_link=opportunity.application_link or "",
            source_url=opportunity.source_url or "",
            country=opportunity.country,
            research_areas=opportunity.research_areas or [],
            required_skills=opportunity.required_skills or [],
            programming_languages=opportunity.programming_languages or [],
            professor=opportunity.professor,
            professor_email=opportunity.professor_email,
            confidence_score=float(opportunity.confidence_score or 0.5),
        )
        is_active = opportunity.is_active

    builder = KGBuilderAgent()
    try:
        result = await builder.ingest_opportunity(
            opportunity_id,
            extracted,
            is_active=is_active,
        )
    finally:
        await builder.close()

    logger.info(
        "graph_indexed",
        opp_id=opportunity_id,
        entities=result["entities_created"],
        relationships=result["relationships_created"],
    )
    return {"opp_id": opportunity_id, "status": "indexed", **result}


@celery_app.task(
    name="app.workers.graph_worker.rebuild_opportunity_graph",
    bind=True,
    max_retries=3,
    queue="default",
)
def rebuild_opportunity_graph(self, after_id: str | None = None, batch_size: int = 100) -> dict:
    """Backfill a bounded page of PostgreSQL opportunities into Neo4j."""
    try:
        result = asyncio.run(_async_rebuild_opportunity_graph(after_id, batch_size))
    except Exception as exc:
        logger.error("graph_backfill_failed", after_id=after_id, error=str(exc))
        raise self.retry(exc=exc, countdown=min(60 * (2**self.request.retries), 900)) from exc

    for opportunity_id in result["failed_ids"]:
        index_opportunity_graph.delay(opportunity_id)

    if result["has_more"] and result["next_after_id"]:
        rebuild_opportunity_graph.delay(
            after_id=result["next_after_id"],
            batch_size=batch_size,
        )

    logger.info(
        "graph_backfill_batch_finished",
        scanned=result["scanned"],
        indexed=result["indexed"],
        failed=result["failed"],
        next_after_id=result["next_after_id"],
    )
    return {key: value for key, value in result.items() if key != "failed_ids"}


async def _async_rebuild_opportunity_graph(
    after_id: str | None,
    batch_size: int,
) -> dict:
    from app.core.database import async_session_factory
    from app.models.db.opportunity import Opportunity

    stmt = select(Opportunity.id).order_by(Opportunity.id).limit(batch_size)
    if after_id:
        stmt = stmt.where(Opportunity.id > UUID(after_id))

    async with async_session_factory() as db:
        result = await db.execute(stmt)
        opportunity_ids = [str(row[0]) for row in result.all()]

    indexed = 0
    failed_ids = []
    for opportunity_id in opportunity_ids:
        try:
            result = await _async_index_opportunity_graph(opportunity_id)
            if result["status"] == "indexed":
                indexed += 1
        except Exception as exc:
            logger.warning("graph_backfill_item_failed", opp_id=opportunity_id, error=str(exc))
            failed_ids.append(opportunity_id)

    has_more = len(opportunity_ids) == batch_size
    return {
        "scanned": len(opportunity_ids),
        "indexed": indexed,
        "failed": len(failed_ids),
        "failed_ids": failed_ids,
        "next_after_id": opportunity_ids[-1] if opportunity_ids else None,
        "has_more": has_more,
    }
