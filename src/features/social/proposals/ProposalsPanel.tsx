import { GitPullRequest, RefreshCw } from 'lucide-react'
import { useState, useCallback } from 'react'
import { toast } from 'sonner'
import { useGeoProposals, type ProposalTargetEntity } from '../hooks/useGeoProposals'
import type { GeoProposal } from '@/lib/nostr/geo-proposal'
import { getProposalReviewState } from '@/lib/nostr/geo-proposal'
import { TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { ProposalCard } from './ProposalCard'

interface ProposalsPanelProps<T extends ProposalTargetEntity = ProposalTargetEntity> {
	/** The dataset or Time Map to show proposals for */
	target: T | null
	/** Current user's pubkey */
	currentUserPubkey?: string
	/** Callback when a proposal overlay visibility is toggled */
	onToggleProposalOverlay?: (proposal: GeoProposal, visible: boolean) => void
	/** Callback when a proposal is accepted (dataset or Time Map republished) */
	onProposalAccepted?: (updated: T) => void
	/** Set of proposal IDs whose overlay is visible */
	visibleProposalIds?: Set<string>
	className?: string
}

export function ProposalsPanel<T extends ProposalTargetEntity = ProposalTargetEntity>({
	target,
	currentUserPubkey,
	onToggleProposalOverlay,
	onProposalAccepted,
	visibleProposalIds = new Set(),
	className = '',
}: ProposalsPanelProps<T>) {
	const { proposals, openCount, isLoading, acceptProposal, rejectProposal } = useGeoProposals({
		target,
	})

	const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())

	const isOwner = !!(currentUserPubkey && target?.pubkey && currentUserPubkey === target.pubkey)
	const isTimeMapTarget = target?.kind === TIME_MAP_KIND

	const toggleExpanded = useCallback((proposalId: string) => {
		setExpandedIds((prev) => {
			const next = new Set(prev)
			if (next.has(proposalId)) {
				next.delete(proposalId)
			} else {
				next.add(proposalId)
			}
			return next
		})
	}, [])

	const handleAccept = useCallback(
		async (proposal: GeoProposal) => {
			try {
				const updated = await acceptProposal(proposal)
				toast.success('Proposal accepted')
				onProposalAccepted?.(updated as T)
			} catch (error) {
				console.error('Failed to accept proposal', error)
				toast.error(error instanceof Error ? error.message : 'Failed to accept proposal')
			}
		},
		[acceptProposal, onProposalAccepted],
	)

	const handleReject = useCallback(
		async (proposal: GeoProposal, reason: string) => {
			try {
				await rejectProposal(proposal, reason.trim() || undefined)
				toast.success('Change request sent')
			} catch (error) {
				console.error('Failed to request changes', error)
				toast.error(error instanceof Error ? error.message : 'Failed to request changes')
			}
		},
		[rejectProposal],
	)

	const handleRejectWithoutReason = useCallback(
		async (proposal: GeoProposal) => {
			try {
				await rejectProposal(proposal)
				toast.success('Proposal rejected')
			} catch (error) {
				console.error('Failed to reject proposal', error)
				toast.error(error instanceof Error ? error.message : 'Failed to reject proposal')
			}
		},
		[rejectProposal],
	)

	if (!target) {
		return (
			<div className={`p-4 text-center text-sm text-muted-foreground ${className}`}>
				Select a Map or Time Map to view edit proposals.
			</div>
		)
	}

	const openProposals = proposals.filter((p) => p.status === 'open')
	const needsChangesProposals = proposals.filter(
		(p) => getProposalReviewState(p.status, p.statusInfo?.reason) === 'needs_changes',
	)
	const resolvedProposals = proposals.filter((p) => {
		const reviewState = getProposalReviewState(p.status, p.statusInfo?.reason)
		return reviewState !== 'open' && reviewState !== 'needs_changes'
	})

	return (
		<div className={`flex flex-col h-full ${className}`}>
			{/* Header */}
			<div className="flex-shrink-0 border-b border-border pb-3 mb-3">
				<div className="flex items-center justify-between gap-2">
					<div className="flex items-center gap-2 min-w-0">
						<GitPullRequest className="h-4 w-4 text-muted-foreground flex-shrink-0" />
						<h3 className="text-sm font-semibold text-foreground">Edit Proposals</h3>
					</div>
					{openCount > 0 && (
						<span className="text-xs font-medium px-1.5 py-0.5 rounded-full bg-ok/15 text-ok">
							{openCount} open
						</span>
					)}
				</div>
			</div>

			{/* Proposals list */}
			<div className="flex-1 overflow-y-auto min-h-0">
				{isLoading && proposals.length === 0 ? (
					<div className="flex items-center justify-center py-8 text-sm text-muted-foreground">
						<RefreshCw className="h-4 w-4 animate-spin mr-2" />
						Loading proposals...
					</div>
				) : proposals.length === 0 ? (
					<div className="text-center py-8 text-sm text-muted-foreground">
						<GitPullRequest className="h-8 w-8 mx-auto mb-2 text-muted-foreground" />
						<p>No edit proposals</p>
						<p className="text-xs mt-1">
							Others can propose changes to this {isTimeMapTarget ? 'Time Map' : 'Map'}.
						</p>
					</div>
				) : (
					<div className="space-y-2">
						{/* Open proposals */}
						{openProposals.map((pw) => {
							const id = pw.proposal.id ?? pw.proposal.proposalId ?? ''
							return (
								<ProposalCard
									key={id}
									proposalWithStatus={pw}
									isOwner={isOwner}
									isExpanded={expandedIds.has(id)}
									isOverlayVisible={visibleProposalIds.has(id)}
									onToggleExpanded={() => toggleExpanded(id)}
									onToggleOverlay={
										onToggleProposalOverlay
											? () => onToggleProposalOverlay(pw.proposal, !visibleProposalIds.has(id))
											: undefined
									}
									onAccept={() => handleAccept(pw.proposal)}
									onRequestChanges={(reason) => handleReject(pw.proposal, reason)}
									onReject={() => handleRejectWithoutReason(pw.proposal)}
								/>
							)
						})}

						{/* Proposals with requested changes */}
						{needsChangesProposals.length > 0 && (
							<>
								{openProposals.length > 0 && (
									<div className="border-t border-border pt-2 mt-2">
										<span className="text-[10px] font-medium text-primary uppercase tracking-wider">
											Changes requested
										</span>
									</div>
								)}
								{needsChangesProposals.map((pw) => {
									const id = pw.proposal.id ?? pw.proposal.proposalId ?? ''
									return (
										<ProposalCard
											key={id}
											proposalWithStatus={pw}
											isOwner={isOwner}
											isExpanded={expandedIds.has(id)}
											isOverlayVisible={visibleProposalIds.has(id)}
											onToggleExpanded={() => toggleExpanded(id)}
											onToggleOverlay={() =>
												onToggleProposalOverlay?.(pw.proposal, !visibleProposalIds.has(id))
											}
											onAccept={() => handleAccept(pw.proposal)}
											onRequestChanges={(reason) => handleReject(pw.proposal, reason)}
											onReject={() => handleRejectWithoutReason(pw.proposal)}
										/>
									)
								})}
							</>
						)}

						{/* Resolved proposals */}
						{resolvedProposals.length > 0 && (
							<>
								{(openProposals.length > 0 || needsChangesProposals.length > 0) && (
									<div className="border-t border-border pt-2 mt-2">
										<span className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">
											Resolved
										</span>
									</div>
								)}
								{resolvedProposals.map((pw) => {
									const id = pw.proposal.id ?? pw.proposal.proposalId ?? ''
									return (
										<ProposalCard
											key={id}
											proposalWithStatus={pw}
											isOwner={isOwner}
											isExpanded={expandedIds.has(id)}
											isOverlayVisible={visibleProposalIds.has(id)}
											onToggleExpanded={() => toggleExpanded(id)}
											onToggleOverlay={() =>
												onToggleProposalOverlay?.(pw.proposal, !visibleProposalIds.has(id))
											}
											onAccept={() => handleAccept(pw.proposal)}
											onRequestChanges={(reason) => handleReject(pw.proposal, reason)}
											onReject={() => handleRejectWithoutReason(pw.proposal)}
										/>
									)
								})}
							</>
						)}
					</div>
				)}
			</div>
		</div>
	)
}
