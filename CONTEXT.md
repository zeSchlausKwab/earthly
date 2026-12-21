# Earthly domain language

This document defines the product terms used when Earthly authors map data. It is intentionally narrower than the implementation vocabulary.

[`SPEC.md`](SPEC.md) is the authority for Earthly's event kinds, product nouns (Map, Story, Atlas, Sighting, Live), embedded presentations, canonical routes, and shortlinks. Legacy implementation terms below do not override it: Dataset → Map, Context → Atlas, Map Stack → Shelf, Inspector → Margin, conversation → Thread, and destination controls → the working copy's Publish menu.

## Local draft

A **local draft** is recoverable, unpublished work saved on the current device for the active account. A geometry draft owns its features, metadata, external file references, context attachments, and publish channel.

Use **Local drafts** or **Saved work** in the UI. Do not call this a workspace. `GeoEditorWorkspace` remains an internal compatibility name for the index that groups revisions of one local draft.

A published Map can still have a retained local draft. **Published** means its draft matches the last known publication when comparison is available; **Unpublished changes** means its content differs. Selection and opening an editor do not count as changes. If an older draft's published source is unavailable, comparison is explicitly unknown. The inventory normally shows one row per Map; saved alternatives are disclosed only when they exist, not as a redundant single-draft container.

## Publish channel

A **publish channel** answers who receives the record:

- **Public** — publish through the user's normal Nostr outbox.
- **Private group** — encrypt and save through the group's MLS coordinator.
- **Field session** — publish to the nearby session relay according to that session's policy.

The active draft owns its channel. Navigation may suggest a channel for a new draft, but changing routes must never silently turn an existing private or nearby draft into a public one.

## Context attachment

A **context attachment** says what public subject a record belongs to, such as “Roman ruins in Carinthia.” It becomes a `c` reference when published.

A context attachment does not provide privacy and is not a storage container. A public draft may have zero or more context attachments.

## Browse scope

A **browse scope** filters the records shown in catalogs and panels. Opening a Context may set a browse scope. Browsing and attaching are distinct actions: leaving a filter does not silently rewrite a saved draft, and merely viewing a Context must not retarget existing work.

## Destination indicator

The **destination indicator** is the single UI summary of the active authoring outcome. It combines the actual publish channel with the relevant attachment:

- `Public · Unattached`
- `Public · Roman ruins in Carinthia`
- `Private · Alpine rescue`
- `Nearby · Saturday survey`

When no draft is active, the indicator describes the destination a newly created dataset would inherit from the current route. If that destination cannot be resolved, the UI keeps it visible as unavailable and publishing is blocked; it must not fall back to Public.

Drafts saved before publish channels were persisted are quarantined as **Destination needed**. They remain recoverable, but publishing and public Blossom upload stay blocked until their destination can be classified explicitly.

The Local drafts panel is the recovery surface for that classification. It lets the user choose Public, one of their active Private groups, or an active Field session. Merely opening a route never performs this migration.

The indicator's close action leaves the current destination or scope while preserving saved work. Leaving Private or Nearby never converts that draft to Public. A separate, explicit destination-change action is required for conversion.

## Thread

A **Thread** is a durable conversation about a piece of work, with its own working set, read-only references, and AI-run history. One Thread may work on several Maps and Stories; viewing another object, publishing a draft, or moving the Thread does not change its identity.

**Working set**: The named local drafts a Thread is explicitly allowed to change. A reference, visible layer, or inspected object is not a working-set member merely because the user can see it.

**Viewing**: The object currently shown in the panel. **Drawing into**: The single Map receiving manual geometry; neither determines which drafts a Thread may change.

**Thread reference**: Read-only source material explicitly supplied to a Thread, including foreign Maps, individual features, Stories, and local drafts. A feature reference retains its feature scope; presentation overrides belong to the consuming Story, never to the source.

**AI changes**: Suggested or applied changes to local drafts. These are distinct from an **edit proposal** sent to another author and from **publication** to an audience.

New AI draft creation and committed content changes highlight the Thread's editing-access control and the affected draft's View/Preview control. Opening the editing list acknowledges its cue; successfully viewing a draft acknowledges that draft. Attention is scoped to the active account and session, and respects reduced motion. The first geometry-bearing Map created during a run appears as a local Shelf preview without changing the camera, manual drawing target, or visible chat. Later writes refresh surviving previews but never undo Hide, Remove, or Clear. Opening its editor replaces the preview with the regular active draft row.

## Edit state

An **edit state** is retained authoring work for a Dataset, Story, or Context. It owns its local draft and remains alive when another sidebar surface is selected.

Selecting an edit-state button changes which retained authoring surface is visible. It does not start a conversation, close another edit state, or publish anything. Explicitly opening a Dataset edit reveals its single draft row and replaces its published twin on the canvas. After that, Eye hides/shows its geometry, and Remove or Clear takes it off the canvas without discarding saved work, closing Chat, or changing AI editing permissions. Background draft updates must respect that choice; explicitly reopening the draft reveals it again. Story and Context edit states do not change the Map Stack. A visible activity indicator may show that an AI run is working on an edit state without forcing it open.

## Inspector

The **Inspector** is the single read-only sidebar surface for the most recently inspected published Dataset, Story, Context, Sighting, or Beacon. Inspecting a subject may replace the Inspector's subject, but has no authoring side effects. Local drafts remain in their retained edit state; viewing one must not masquerade as inspection of a published revision.

In particular, inspection does not change browse scope, create or retarget a local draft, activate an edit state, alter Chat references, or influence an AI run. Opening a Story—from its Browse row or a shared URL—is also an explicit presentation action: Earthly reveals its referenced Datasets on the Map Stack and frames their geometry while showing the read-only Story in the Inspector. Adding something to Chat and editing or forking it remain separate explicit actions.

## AI run

An **AI run** is one execution owned by a Thread with its reading context and permitted working set captured when the user sends. Read-only runs need no editing target; creating requested new local drafts requires creation permission, and changing existing objects requires an explicit working-set member.

Earthly initially executes at most one AI run globally. Other conversations remain browsable and composable while it works, but cannot start another run until it finishes or is stopped. The owning conversation and target edit state display the run's current status.

## Referenceable publication

A **publication reference** identifies published source material. A **local draft reference** identifies unpublished work during authoring and must be resolved before its consumer is published; referring to local work does not itself publish it.

Publication of dependent objects retains each object's audience and reports each result separately. A reference never silently converts private work to public material.

## Delete

**Delete** publishes the applicable Nostr deletion event for an owned entity and hides the publication locally. The UI uses the direct verb **Delete** while briefly acknowledging that relays or peers may retain copies.

Delete is distinct from **Remove from map**, **Remove from Chat**, **Discard local draft**, and **Delete saved work from this device**. Deleting saved work must never implicitly delete its conversation.

## Avoided terms

- **Workspace** — overloaded across local drafts, MLS groups, field sessions, and AI chat. Keep it internal unless referring to a specific legacy type.
- **Isolated** for destination — reserved for Map Stack visibility. Use **Unattached** when a public record has no Context.

## Map content language

**Map callout**:
An author-owned contextual card attached to a geometry and presented on the map without requiring hover or selection. The geometry owns its callouts; compact, collapsed, or hidden states are local presentation only.
_Avoid_: Annotation, popup, overlay box

**Annotation**:
A text-bearing point geometry whose map position is its authored subject. Unlike a map callout, it is geometry rather than contextual content owned by another geometry.
_Avoid_: Callout

## Experience development language

**Test identity**:
A deterministic account and signer used to execute automated scenarios. A test identity has credentials but no assumed goals, patience, or product sophistication.
_Avoid_: Persona, test user

**Experience persona**:
A behavioral archetype defined by a job, product and domain sophistication, patience, constraints, and abandonment triggers. It never contains credentials and may be used by different test identities.
_Avoid_: Test identity, demographic profile

**Journey**:
An end-to-end user goal with an entry state, outcome, recovery branch, and follow-up task. A collaborative journey may involve several experience personas in different roles.
_Avoid_: Test case, feature tour

**Scenario run**:
One experience persona attempting one journey on a particular platform and under stated conditions such as connectivity, privacy, and starting state.
_Avoid_: Journey, persona

**Capability**:
A reusable product behavior that supports one or more journey steps, such as capture, inspect, organize, share, recover, or synchronize. Capabilities are the unit used to find common ground between personas.
_Avoid_: Persona feature

**Experience finding**:
An observed blocker, confusion, contradiction, recovery failure, or product opportunity from a scenario run. A finding records its evidence level and affected capabilities; it is not automatically a feature request.
_Avoid_: Requirement, user request

**Evidence level**:
The provenance of an experience persona or finding: hypothetical, stakeholder-informed, user-observed, or repeatedly validated. Simulated behavior must never be presented as user validation.

**Intent lane**:
A lightweight entry path shaped around Explore, Capture, Coordinate, Build, or Analyze. An intent lane reveals appropriate complexity without becoming a persistent mode that locks the user out of other work.
_Avoid_: App mode, persona mode

**Review lens**:
A stakeholder perspective applied after a scenario run, such as accessibility, privacy, domain practice, product strategy, or platform parity. A review lens evaluates a journey but does not pretend to be its user.
_Avoid_: Persona
