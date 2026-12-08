from __future__ import annotations

import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

from django.conf import settings
from django.db.models import Q
from django.utils import timezone

from polyfile.apps.accounts.models import User, UserBlock, UserSettings
from polyfile.apps.storage.models import FsNode, NodeAccessGrant
from polyfile.apps.storage.naming import next_free_name
from polyfile.core.exceptions import (
    BadRequest,
    FsNodeNotFoundError,
    InvalidUserStorageError,
    NotFound,
)

_ROLE_ORDER = {
    NodeAccessGrant.Role.VIEWER: 0,
    NodeAccessGrant.Role.EDITOR: 1,
}
_OWNER_ROLE = "owner"


@dataclass(frozen=True)
class NodeAccess:
    """Effective access for one node in one request."""

    actor: User
    node: FsNode
    role: str
    grants: tuple[NodeAccessGrant, ...] = ()
    access_root_id: uuid.UUID | None = None
    ancestors: tuple[FsNode, ...] = ()

    @property
    def root_id(self) -> uuid.UUID:
        return self.access_root_id or self.node.pk

    @property
    def is_shared(self) -> bool:
        return self.node.owner_id != self.actor.pk or self.node.is_symlink

    @property
    def _can_write(self) -> bool:
        return self.role in (NodeAccessGrant.Role.EDITOR, _OWNER_ROLE)

    def as_payload(self) -> dict[str, Any]:
        can_write = self._can_write
        # An alias row belongs to the recipient: the link name itself can
        # always be renamed or removed, while the content inside stays gated
        # by the grant role.
        is_owner = self.node.owner_id == self.actor.pk
        # Both the grant API and the public share API load the node with
        # ``owner=actor``, and a shared folder link is never a sharing root
        # (no nested sharing).
        can_manage_sharing = is_owner and not self.node.is_symlink
        return {
            "role": self.role,
            "is_shared": self.is_shared,
            "is_link": self.node.is_symlink,
            "can_read": True,
            "can_write": can_write,
            "can_rename": can_write or is_owner,
            "can_move": can_write or is_owner,
            "can_trash": can_write or is_owner,
            "can_manage_access": can_manage_sharing,
            "can_manage_public_link": can_manage_sharing,
        }


def _load_chain(node: FsNode) -> tuple[FsNode, ...]:
    """Return the node and active ancestors, oldest ancestor last.

    This intentionally mirrors ``get_fs_node_ancestors``: the database driver
    does not provide a reliably faster planner for recursive CTEs on the
    depth-based lookups this implementation already uses elsewhere.
    """

    chain = [node]
    parent_id = node.parent_id
    seen = {node.pk}

    while parent_id is not None and parent_id not in seen:
        parent = (
            FsNode.objects.filter(pk=parent_id, owner=node.owner)
            .only("id", "parent_id")
            .first()
        )
        if parent is None:
            break
        if parent.pk in seen:
            break
        seen.add(parent.pk)
        chain.append(parent)
        parent_id = parent.parent_id

    return tuple(reversed(chain))


def _access_q(actor: User, node_ids: tuple[uuid.UUID, ...]) -> Q:
    if not node_ids:
        return Q(pk__isnull=True)
    return Q(user=actor, node_id__in=node_ids)


def get_node_access(
    actor: User,
    node_id: uuid.UUID,
    *,
    ancestors: tuple[FsNode, ...] = (),
) -> NodeAccess:
    """Resolve the effective access context for an actor and node.

    The node is loaded without owner scoping. This is intentional for 404-safe
    IDOR behavior: every check can compare the loaded tree against the
    authorized grants, but a foreign-only UUID always resolves to NotFound.

    :raises FsNodeNotFoundError: When the actor has no access.
    """

    node = FsNode.active.get(pk=node_id)
    if node.owner_id == actor.pk:
        return NodeAccess(
            actor=actor,
            node=node,
            role=_OWNER_ROLE,
            ancestors=ancestors,
        )

    chain = ancestors or _load_chain(node)
    chain_ids = tuple(item.pk for item in chain)
    grants = tuple(
        NodeAccessGrant.active.filter(_access_q(actor, chain_ids)).order_by(
            "node_id", "role", "created_at"
        )
    )

    if not grants:
        raise FsNodeNotFoundError(
            detail=f'Can not access node "{node_id}" - no such file or directory',
        )

    matched_node_ids = {grant.node_id for grant in grants}
    topmost_index = 0
    for index, ancestor in enumerate(chain):
        if ancestor.pk in matched_node_ids:
            topmost_index = index
            break
    topmost_match = chain[topmost_index]
    effective_role_name = max(
        (grant.role for grant in grants),
        key=lambda role: _ROLE_ORDER.get(role, -1),
    )

    return NodeAccess(
        actor=actor,
        node=node,
        role=effective_role_name,
        grants=grants,
        access_root_id=topmost_match.pk,
        ancestors=() if topmost_match.pk == node.pk else chain[topmost_index:-1],
    )


def _load_chains_by_levels(
    root_ids: Iterable[uuid.UUID],
) -> dict[uuid.UUID, tuple[uuid.UUID, ...]]:
    """Load parent chains for many nodes with one query per level.

    ``_load_chain()`` walks a single node level by level, so resolving a whole
    page of children would repeat the same levels once per row. This variant
    fetches whole levels in bulk and reuses the chain built one level up, which
    makes the cost tree depth plus one instead of one walk per row.

    Chains are not owner-scoped here: ``transfer_subtree()`` moves a whole
    subtree together with its rows, so parent links never cross owners while
    the tree is consistent, and authorization is still decided by the explicit
    grant match below rather than by the walk itself.

    Roots that are gone from ``FsNode.active`` (trashed or deleted) are left out
    of the result entirely: callers treat a missing chain as "unreachable"
    instead of silently granting access through a stale parent link.

    :return: ``{root_id: chain}`` ordered oldest ancestor first, root last.
    """

    wanted = {pk for pk in root_ids if pk is not None}
    parents: dict[uuid.UUID, uuid.UUID | None] = {}

    while wanted:
        rows = list(FsNode.active.filter(id__in=wanted).only("id", "parent_id"))
        found = {row.id: row.parent_id for row in rows}
        if not found:
            # Everything still pending is gone from the active set.
            break

        wanted = set()
        for node_id, parent_id in found.items():
            parents[node_id] = parent_id
            if parent_id is None or parent_id in parents:
                continue
            wanted.add(parent_id)

    return {
        root_id: _chain_up_to(root_id, parents)
        for root_id in root_ids
        if root_id is not None and root_id in parents
    }


def _chain_up_to(node_id: uuid.UUID, parents: dict[uuid.UUID, uuid.UUID | None]) -> tuple[uuid.UUID, ...]:
    """Return the chain of ``node_id`` itself, oldest ancestor first.

    Mirrors ``_load_chain()`` without loading rows, so batch resolution can
    reuse one parent map for the whole page. Cycles are cut off at the node
    that was already visited.
    """

    ancestors: list[uuid.UUID] = []
    seen = {node_id}
    current = node_id

    while True:
        parent_id = parents.get(current)
        if parent_id is None or parent_id in seen:
            break
        seen.add(parent_id)
        ancestors.append(parent_id)
        current = parent_id

    return tuple(reversed([node_id, *ancestors]))


def _match_chain_grants(
    chain_ids: tuple[uuid.UUID, ...],
    grants_by_node: dict[uuid.UUID, list[NodeAccessGrant]],
) -> tuple[str, uuid.UUID, NodeAccessGrant] | None:
    """Pick the strongest grant that reaches ``chain_ids``.

    Returns ``(role, access_root_id, matched_grants)`` or ``None`` when no
    accepted grant on the chain belongs to this actor. The role is the max over
    every grant found on the chain and ``access_root_id`` the outermost node
    carrying a match, so a batched row cannot end up with a different answer
    than ``get_node_access()`` for the same row.
    """

    matched_ids = {node_id for node_id in chain_ids if grants_by_node.get(node_id)}
    if not matched_ids:
        return None

    matched_grants: list[NodeAccessGrant] = []
    access_root_id: uuid.UUID | None = None
    for node_id in reversed(chain_ids):
        grants = grants_by_node.get(node_id) or ()
        matched_grants.extend(grants)
        if not grants:
            continue
        # Chain is ordered oldest ancestor first, so the last match while
        # walking backwards is the outermost one.
        access_root_id = node_id

    effective_role = max(
        (grant.role for grant in matched_grants),
        key=lambda role: _ROLE_ORDER.get(role, -1),
    )
    return effective_role, access_root_id or chain_ids[-1], tuple(matched_grants)


def get_many_node_access(
    actor: User,
    children: Iterable[FsNode],
) -> dict[uuid.UUID, NodeAccess]:
    """Batch-resolve effective access for one page of listing children.

    Per-row ``get_node_access()`` costs a chain walk plus a grant query for
    every child, so exposing the same capability payload in listings turned a
    page into hundreds of queries. Every row here is resolved from a shared
    parent map and a single grant lookup:

    - Rows the actor owns take the owner branch without any query at all, which
      makes an own-tree page completely free.
    - Symlink rows resolve against their ``link_target`` chain, the same way a
      single alias listing does. The alias row itself carries no grants, so
      neither is it used as a grant anchor.
    - A row with no accepted grant on its chain gets a read-only payload rather
      than nothing: listings must never render a folder without ``access`` nor
      claim more than the user actually holds. Each row is resolved from its own
      ancestor chain, so the listed directory need not be passed in.

    :param actor: The authenticated user whose effective permissions are
        resolved for every row of the page.
    :param children: Iterable of listing rows, including trashed-free active
        ones. Rows without a primary key are skipped.
    :return: Mapping ``{node_id: NodeAccess}`` for the rows that resolved. A
        missing key means no payload could be attached (see above).
    """

    rows = [row for row in children if row.pk is not None]
    resolved: dict[uuid.UUID, NodeAccess] = {}
    if not rows or actor is None:
        return resolved

    pending_rows: list[FsNode] = []
    for row in rows:
        if not row.is_symlink and row.owner_id == actor.pk:
            resolved[row.pk] = NodeAccess(actor=actor, node=row, role=_OWNER_ROLE)
        else:
            pending_rows.append(row)

    if not pending_rows:
        return resolved

    # Aliases resolve through their target; own rows resolve through themselves.
    target_of: dict[uuid.UUID, uuid.UUID] = {}
    wanted_ids: set[uuid.UUID] = set()
    for row in pending_rows:
        if row.is_symlink and row.link_target_id is not None:
            target_of[row.pk] = row.link_target_id
            wanted_ids.add(row.link_target_id)
        else:
            wanted_ids.add(row.pk)

    chains = _load_chains_by_levels(wanted_ids)

    needed_ids: set[uuid.UUID] = set()
    for chain in chains.values():
        needed_ids.update(chain)

    grants_by_node: dict[uuid.UUID, list[NodeAccessGrant]] = {}
    if needed_ids:
        for grant in NodeAccessGrant.active.filter(
            _access_q(actor, tuple(sorted(needed_ids))),
        ).only("node_id", "role", "created_at"):
            grants_by_node.setdefault(grant.node_id, []).append(grant)

    for row in pending_rows:
        if row.is_symlink and row.link_target_id is not None:
            chain_ids = chains.get(target_of[row.pk], ())
        else:
            chain_ids = chains.get(row.pk, ())

        match = _match_chain_grants(chain_ids, grants_by_node) if chain_ids else None
        if match is None:
            # Nothing accepted reaches this row (or the target is gone).
            resolved[row.pk] = NodeAccess(
                actor=actor,
                node=row,
                role=NodeAccessGrant.Role.VIEWER.value,
            )
            continue

        role_name, access_root_id, matched_grants = match
        resolved[row.pk] = NodeAccess(
            actor=actor,
            node=row,
            role=role_name,
            grants=matched_grants,
            access_root_id=access_root_id,
        )

    return resolved


def is_read_access(actor: User, node: FsNode) -> bool:
    """Return whether the actor may read a node.

    Public links use ``skip_permission_check`` instead of passing a foreign
    actor, so this remains an authenticated read authorization primitive.
    """

    if node.owner_id == actor.pk:
        return True
    chain_ids = tuple(item.pk for item in _load_chain(node))
    return NodeAccessGrant.active.filter(_access_q(actor, chain_ids)).exists()


def visible_children(owner: User, node: FsNode):
    """Return active child nodes of a node for the node owner."""

    return FsNode.active.filter(owner=owner, parent=node)


def _ensure_recipient_accepts_offers(actor: User, recipient: User) -> None:
    """Reject offers for a recipient who is blocked or opted out.

    The answer is deliberately neutral: a blocked sender must not be able to
    distinguish blocking from the recipient's own privacy setting.
    """

    blocked = UserBlock.objects.filter(
        Q(owner=recipient, blocked=actor) | Q(owner=actor, blocked=recipient),
    ).exists()
    user_settings, _created = UserSettings.objects.get_or_create(user=recipient)
    if blocked or user_settings.who_can_share == UserSettings.WhoCanShare.NOBODY:
        raise BadRequest(detail="This user can not receive sharing offers")


def _enforce_offer_limits(actor: User, recipient: User) -> None:
    """Enforce the server-side offer ceilings from the sharing plan."""

    now = timezone.now()
    pair_limit = getattr(settings, "POLYFILE_SHARING_MAX_PENDING_PER_PAIR", 3)
    pending_pair = NodeAccessGrant.objects.filter(
        _offers_q(), node__owner=actor, user=recipient,
    ).count()
    if pending_pair >= pair_limit:
        raise BadRequest(
            detail="Too many pending offers for this recipient",
        )

    recipient_limit = getattr(
        settings, "POLYFILE_SHARING_MAX_PENDING_PER_RECIPIENT", 10,
    )
    pending_recipient = NodeAccessGrant.objects.filter(
        _offers_q(), user=recipient,
    ).count()
    if pending_recipient >= recipient_limit:
        raise BadRequest(
            detail="Too many pending offers for this recipient",
        )

    day_limit = getattr(settings, "POLYFILE_SHARING_MAX_PENDING_PER_DAY", 5)
    sent_today = NodeAccessGrant.objects.filter(
        created_by=actor,
        created_at__gte=now - timedelta(days=1),
    ).count()
    if sent_today >= day_limit:
        raise BadRequest(
            detail="The daily limit of sharing offers is reached",
        )


def create_or_activate_grant(
    actor: User,
    node_id: uuid.UUID,
    *,
    user_id: int,
    role: NodeAccessGrant.Role = NodeAccessGrant.Role.VIEWER,
) -> NodeAccessGrant:
    """Create or update an explicit access offer.

    A new offer starts as ``pending``. Re-issuing after a decline, revocation
    or leave returns the record to ``pending``. An already accepted grant is
    updated in place so the owner can change the role immediately.
    """

    if actor.pk is not None and user_id == actor.pk:
        raise BadRequest(detail="The owner already has access to their own node")

    node = FsNode.active.filter(pk=node_id, owner=actor).first()
    if node is None:
        raise FsNodeNotFoundError(
            detail=f'Can not access node "{node_id}" - no such file or directory',
        )
    if not node.is_directory:
        raise BadRequest(detail="Only directories can be shared")
    if node.is_symlink:
        raise BadRequest(detail="Shared folder links can not be shared")
    if not actor.is_active:
        raise BadRequest(detail="The sender must be an active user")
    recipient = User.objects.filter(pk=user_id, is_active=True).first()
    if recipient is None:
        raise BadRequest(detail="The recipient user is not active")

    existing = (
        NodeAccessGrant.objects.filter(node=node, user=recipient).first()
    )
    still_accepted = (
        existing is not None
        and existing.state == NodeAccessGrant.State.ACCEPTED
        and existing.revoked_at is None
    )
    if not still_accepted:
        _ensure_recipient_accepts_offers(actor, recipient)
        _enforce_offer_limits(actor, recipient)

    if existing is None:
        return NodeAccessGrant.objects.create(
            node=node,
            user=recipient,
            created_by=actor,
            role=role,
            state=NodeAccessGrant.State.PENDING,
        )

    existing.role = role
    existing.revoked_at = None
    if not still_accepted:
        existing.state = NodeAccessGrant.State.PENDING
        # A re-offer is a new offer: refresh its TTL and the daily ceiling.
        existing.created_at = timezone.now()
    existing.save(
        update_fields=("role", "revoked_at", "state", "created_at", "updated_at"),
    )
    return existing


def apply_block_effects(blocking_user: User, blocked_user: User) -> None:
    """Tear down sharing between two users when one blocks the other.

    Accepted grants are deleted in both directions (their aliases are removed
    with them). Pending offers are moved to ``declined`` so the sender only
    sees a normal refusal, without any hint of the blocking.
    """

    direct = Q(node__owner=blocking_user, user=blocked_user) | Q(
        node__owner=blocked_user, user=blocking_user,
    )
    accepted = NodeAccessGrant.objects.filter(direct, state=NodeAccessGrant.State.ACCEPTED)
    FsNode.objects.filter(pk__in=accepted.values("link_node_id")).delete()
    accepted.delete()
    NodeAccessGrant.objects.filter(direct, state=NodeAccessGrant.State.PENDING).update(
        state=NodeAccessGrant.State.DECLINED,
        updated_at=timezone.now(),
    )


def ensure_sharing_enabled() -> None:
    """Raise 404 when the sharing feature is disabled."""
    if getattr(settings, "POLYFILE_SHARING_DISABLED", False):
        raise NotFound(detail="Sharing is not available")



def _recipient_grant(actor: User, grant_id: uuid.UUID) -> NodeAccessGrant:
    grant = (
        NodeAccessGrant.objects.filter(pk=grant_id, user=actor)
        .select_related("node", "node__owner", "user")
        .first()
    )
    if grant is None:
        raise NotFound(detail="Access grant not found")
    return grant


def _active_grant_node(grant: NodeAccessGrant) -> FsNode | None:
    """The shared directory behind an accepted grant, if still usable."""
    node = FsNode.objects.filter(
        pk=grant.node_id,
        deleted_at__isnull=True,
        trashed_at__isnull=True,
        trash_retained_at__isnull=True,
    ).first()
    if node is None or not node.is_directory or node.is_symlink:
        return None
    return node


def materialize_grant_alias(grant: NodeAccessGrant) -> FsNode | None:
    """Create (or reuse) the recipient's alias for an accepted grant.

    The alias lives in the recipient's own tree root and never counts
    against the node quota: it carries no data. Idempotent.
    """
    if grant.link_node_id is not None:
        existing = FsNode.objects.filter(
            pk=grant.link_node_id,
            deleted_at__isnull=True,
            trashed_at__isnull=True,
            trash_retained_at__isnull=True,
        ).first()
        if existing is not None:
            return existing

    node = _active_grant_node(grant)
    if node is None:
        return None

    recipient = grant.user
    if recipient.storage_id is None:
        raise InvalidUserStorageError(
            detail="Your storage is not configured. Contact your administrator",
        )
    alias = FsNode.objects.create(
        type=FsNode.TypeChoices.SYMLINK,
        name=next_free_name(recipient, None, node.name),
        link_target=node,
        owner=recipient,
        storage_id=recipient.storage_id,
        mime_type=FsNode.SYMLINK_MIME_TYPE,
    )
    grant.link_node = alias
    grant.save(update_fields=("link_node", "updated_at"))
    return alias


def delete_grant_alias(grant: NodeAccessGrant) -> None:
    """Remove the recipient's alias for this grant, if any."""
    if grant.link_node_id is None:
        return
    FsNode.objects.filter(pk=grant.link_node_id, type=FsNode.TypeChoices.SYMLINK).delete()
    grant.link_node = None
    grant.save(update_fields=("link_node", "updated_at"))


def accept_grant(actor: User, grant_id: uuid.UUID) -> NodeAccessGrant:
    grant = _recipient_grant(actor, grant_id)
    if grant.state != NodeAccessGrant.State.PENDING:
        raise BadRequest(detail="Only a pending offer can be accepted")
    if grant_status(grant) == "expired":
        raise BadRequest(detail="This offer has expired")
    if grant.node.trashed_at is not None or grant.node.trash_retained_at is not None:
        raise BadRequest(detail="This folder is not available")
    grant.state = NodeAccessGrant.State.ACCEPTED
    grant.save(update_fields=("state", "updated_at"))
    materialize_grant_alias(grant)
    return grant


def decline_grant(actor: User, grant_id: uuid.UUID) -> NodeAccessGrant:
    grant = _recipient_grant(actor, grant_id)
    if grant.state != NodeAccessGrant.State.PENDING:
        raise BadRequest(detail="Only a pending offer can be declined")
    grant.state = NodeAccessGrant.State.DECLINED
    grant.save(update_fields=("state", "updated_at"))
    return grant


def leave_grant(actor: User, grant_id: uuid.UUID) -> NodeAccessGrant:
    grant = _recipient_grant(actor, grant_id)
    if grant.state != NodeAccessGrant.State.ACCEPTED or grant.revoked_at is not None:
        raise BadRequest(detail="Only an accepted grant can be left")
    grant.state = NodeAccessGrant.State.LEFT
    grant.save(update_fields=("state", "updated_at"))
    delete_grant_alias(grant)
    return grant


def revoke_grant(grant: NodeAccessGrant) -> NodeAccessGrant:
    if grant.revoked_at is None:
        grant.revoked_at = timezone.now()
        grant.save(update_fields=("revoked_at", "updated_at"))
    delete_grant_alias(grant)
    return grant


def _active_node_q() -> Q:
    return Q(
        node__deleted_at__isnull=True,
        node__trashed_at__isnull=True,
        node__trash_retained_at__isnull=True,
    )


def _offers_q() -> Q:
    cutoff = timezone.now() - _offer_ttl()
    return (
        Q(state=NodeAccessGrant.State.PENDING, revoked_at__isnull=True)
        & _active_node_q()
        & Q(created_at__gt=cutoff)
    )


def _offer_ttl() -> timedelta:
    return timedelta(
        days=getattr(settings, "POLYFILE_SHARING_OFFER_TTL_DAYS", 30),
    )


def get_incoming_offers(actor: User):
    return (
        NodeAccessGrant.objects.filter(user=actor)
        .filter(_offers_q())
        .select_related("node", "node__owner", "user")
        .order_by("-updated_at")
    )


def get_incoming_grants(actor: User):
    return NodeAccessGrant.active.filter(
        user=actor,
    ).select_related("node", "node__owner", "user").order_by("-updated_at")


def get_active_node_grants(owner: User, node_id: uuid.UUID):
    """Live grants on one node: fresh pending offers and accepted grants.

    Revoked, declined, left and expired records are history and stay in the
    outgoing dashboard list; the share modal shows only what can still be
    managed per recipient.
    """
    accepted_q = Q(
        state=NodeAccessGrant.State.ACCEPTED,
        revoked_at__isnull=True,
    ) & _active_node_q()
    return (
        NodeAccessGrant.objects
        .filter(
            Q(node__owner=owner, node_id=node_id)
            & (_offers_q() | accepted_q),
        )
        .select_related("node", "node__owner", "user")
        .order_by("-updated_at")
    )


def get_outgoing_grants(actor: User):
    return (
        NodeAccessGrant.objects.filter(node__owner=actor)
        .select_related("node", "node__owner", "user")
        .order_by("-updated_at")
    )


def grant_status(grant: NodeAccessGrant) -> str:
    """Derived display status; tombstones as a separate state no longer exist."""
    if grant.revoked_at is not None:
        return "revoked"
    if grant.state == NodeAccessGrant.State.PENDING:
        offer_cutoff = grant.created_at + _offer_ttl()
        if offer_cutoff <= timezone.now():
            return "expired"
    if grant.state == NodeAccessGrant.State.ACCEPTED and (
        grant.node.deleted_at is not None
        or grant.node.trashed_at is not None
        or grant.node.trash_retained_at is not None
    ):
        return "unavailable"
    return grant.state


def grant_payload(grant: NodeAccessGrant) -> dict[str, object]:
    user = grant.user
    return {
        "id": grant.pk,
        "node_id": str(grant.node_id),
        "node_name": grant.node.name,
        "node_type": grant.node.type,
        "owner": grant.node.owner.full_name,
        "user_id": user.pk,
        "recipient_user": user.full_name,
        "role": grant.role,
        "state": grant.state,
        "status": grant_status(grant),
        "link_node_id": str(grant.link_node_id) if grant.link_node_id else None,
        "created_at": grant.created_at.isoformat(),
        "updated_at": grant.updated_at.isoformat(),
        "revoked_at": grant.revoked_at.isoformat() if grant.revoked_at else None,
    }


