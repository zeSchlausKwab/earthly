import { Heart, MessageCircle, PencilLine, Share2, Zap } from 'lucide-react'
import { useActiveAccount } from 'applesauce-react/hooks'
import { nip19 } from 'nostr-tools'
import { useEffect, useMemo, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { GEO_COMMENT_KIND } from '@/lib/nostr/kinds'
import {
	BOOTSTRAP_PRIMARY_SLUG_BY_ADDRESS,
	buildEntityShortlinkPath,
	readEventSlugTag,
} from '@/lib/shortlinks'
import { earthlyPublicUrl } from '@/platform/publicUrl'
import { getEntityShareRouteSegment } from '@/router/entityShareRoute'
import { useGeoReactions, type ReactableEvent } from '../hooks/useGeoReactions'
import { useVisibleSocialCounts, describeCount } from '../hooks/useVisibleSocialCounts'
import { useZapDialogStore } from '../zap/store'
import { deferredSurface } from '../../../components/deferredSurface.tsx'

const ZapDialog = deferredSurface(
	async () => ({ default: (await import('./ZapDialog.tsx')).ZapDialog }),
	'payment options',
)

interface GeoSocialActionsProps {
	/** Any Nostr event that can receive reactions */
	target: ReactableEvent
	onReplyClick?: () => void
	commentCount?: number
	showCommentButton?: boolean
	showAnnotateButton?: boolean
	onAnnotateClick?: () => void
	/** Whether to show the zap button (default: true for geo events) */
	showZapButton?: boolean
	showShareButton?: boolean
	/** Optional entity-specific share surface in the same action position. */
	shareAction?: ReactNode
	className?: string
	compact?: boolean
	loadCounts?: boolean
	/** Reuse the existing count subscription when a containing list offers sorting. */
	onReactionCountChange?: (count: number) => void
}

export function ZapDialogHost() {
	const target = useZapDialogStore((state) => state.target)
	const close = useZapDialogStore((state) => state.close)

	return target ? <ZapDialog target={target} open onClose={close} /> : null
}

function buildSharePath(target: ReactableEvent): string | null {
	if (!target.kind) return null

	if (target.kind === GEO_COMMENT_KIND) {
		const commentTarget = target as {
			rootAddress?: string
			commentId?: string
			dTag?: string
		}
		const rootAddress = commentTarget.rootAddress
		const commentId = commentTarget.commentId ?? commentTarget.dTag
		if (!rootAddress || !commentId) return null

		const [kindValue, pubkey, ...identifierParts] = rootAddress.split(':')
		const rootKind = Number.parseInt(kindValue ?? '', 10)
		const identifier = identifierParts.join(':')
		if (!Number.isFinite(rootKind) || !pubkey || !identifier) return null

		const sharePath = getEntityShareRouteSegment(rootKind)
		if (!sharePath) return null

		const naddr = nip19.naddrEncode({
			kind: rootKind,
			pubkey,
			identifier,
		})
		return `/${sharePath}/${naddr}/comment/${encodeURIComponent(commentId)}`
	}

	const targetWithDTag = target as {
		dTag?: string
		datasetId?: string
		contextId?: string
		pubkey: string
		title?: string
		name?: string
		tags?: readonly (readonly string[])[]
		event?: { tags?: readonly (readonly string[])[] }
		article?: { title?: string }
		context?: { name?: string }
		featureCollection?: { name?: string; properties?: { name?: string } }
		sighting?: { title?: string }
	}
	const identifier = targetWithDTag.dTag ?? targetWithDTag.datasetId ?? targetWithDTag.contextId
	if (!identifier) return null

	const title =
		targetWithDTag.article?.title ??
		targetWithDTag.context?.name ??
		targetWithDTag.featureCollection?.name ??
		targetWithDTag.featureCollection?.properties?.name ??
		targetWithDTag.sighting?.title ??
		targetWithDTag.title ??
		targetWithDTag.name
	const slugTag = readEventSlugTag(targetWithDTag.event?.tags ?? targetWithDTag.tags)

	const shortlinkPath = buildEntityShortlinkPath({
		kind: target.kind,
		pubkey: target.pubkey,
		dTag: identifier,
		title,
		slugTag,
		curatedSlugByAddress: BOOTSTRAP_PRIMARY_SLUG_BY_ADDRESS,
	})
	if (shortlinkPath) return shortlinkPath

	const sharePath = getEntityShareRouteSegment(target.kind)
	if (!sharePath) return null

	const naddr = nip19.naddrEncode({
		kind: target.kind,
		pubkey: target.pubkey,
		identifier,
	})
	return `/${sharePath}/${naddr}`
}

/**
 * Social actions bar for any Nostr event: reactions, zaps, and comments.
 * Works with geo events (GeoDataset, etc.) and regular events (NDKEvent).
 */
export function GeoSocialActions({
	target,
	onReplyClick,
	commentCount,
	showCommentButton = true,
	showAnnotateButton = false,
	onAnnotateClick,
	showZapButton = true,
	showShareButton = true,
	shareAction,
	className = '',
	compact = false,
	loadCounts = true,
	onReactionCountChange,
}: GeoSocialActionsProps) {
	const currentUser = useActiveAccount()
	const { reactionCount, zapCount, userHasReacted, userHasZapped, isLoading, toggleReaction } =
		useGeoReactions({ target, loadCounts })
	const counts = useVisibleSocialCounts(
		target,
		!loadCounts,
		showCommentButton && commentCount === undefined,
	)
	const displayedReactions = loadCounts ? reactionCount : counts.reactions?.value
	const displayedComments = commentCount ?? (!loadCounts ? counts.comments?.value : undefined)
	const openZapDialog = useZapDialogStore((state) => state.open)
	const sharePath = useMemo(() => buildSharePath(target), [target])
	useEffect(() => {
		if (displayedReactions !== undefined) onReactionCountChange?.(displayedReactions)
	}, [displayedReactions, onReactionCountChange])

	const formatCount = (count: number): string => {
		if (count === 0) return ''
		if (count >= 1000) return `${(count / 1000).toFixed(1)}k`
		return count.toString()
	}

	const handleReaction = async () => {
		if (!currentUser) {
			toast.info('Please log in to react')
			return
		}
		try {
			await toggleReaction()
		} catch (error) {
			console.error('Failed to react:', error)
			toast.error('Failed to react')
		}
	}

	const handleZap = () => {
		if (!currentUser) {
			toast.info('Please log in to zap')
			return
		}
		openZapDialog(target)
	}

	const handleShare = async () => {
		if (!sharePath) {
			toast.error('No share route available for this item')
			return
		}

		try {
			await navigator.clipboard.writeText(earthlyPublicUrl(sharePath))
			toast.success('Share link copied')
		} catch (error) {
			console.error('Failed to copy share link:', error)
			toast.error('Failed to copy share link')
		}
	}

	const buttonSize = compact ? 'sm' : 'default'
	const iconSize = compact ? 'h-3.5 w-3.5' : 'h-4 w-4'

	return (
		<div ref={counts.ref} className={`flex items-center gap-1 ${className}`}>
			{/* Heart/Reaction Button */}
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						variant="ghost"
						size={buttonSize}
						onClick={handleReaction}
						disabled={isLoading}
						aria-label={userHasReacted ? 'Unlike' : 'Like'}
						className={`gap-1 ${
							userHasReacted
								? 'text-destructive hover:text-destructive'
								: 'text-muted-foreground hover:text-destructive'
						} rounded-none px-2 text-xs`}
					>
						<Heart className={`${iconSize} ${userHasReacted ? 'fill-current' : ''}`} />
						{displayedReactions === undefined ? (
							!compact && counts.reactions !== undefined ? (
								<span role="img" aria-label="Reaction count unavailable" className="tabular-nums">
									—
								</span>
							) : (
								<span className="sr-only">Reaction count unavailable</span>
							)
						) : displayedReactions > 0 ? (
							<span className="text-xs font-medium tabular-nums">
								{counts.reactions?.approximate ? '≈' : ''}
								{formatCount(displayedReactions)}
							</span>
						) : null}
					</Button>
				</TooltipTrigger>
				<TooltipContent>
					{userHasReacted ? 'You liked this' : currentUser ? 'Like' : 'Log in to like'}
					{!loadCounts ? ` · ${describeCount(counts.reactions)}` : ''}
				</TooltipContent>
			</Tooltip>

			{/* Lightning/Zap Button */}
			{showZapButton && (
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="ghost"
							size={buttonSize}
							onClick={handleZap}
							disabled={isLoading || !currentUser}
							aria-label={userHasZapped ? 'You zapped this' : currentUser ? 'Zap' : 'Log in to zap'}
							className={`gap-1 ${
								userHasZapped
									? 'text-primary hover:text-primary'
									: 'text-muted-foreground hover:text-primary'
							} rounded-none px-2 text-xs`}
						>
							<Zap className={`${iconSize} ${userHasZapped ? 'fill-current' : ''}`} />
							{zapCount > 0 && (
								<span className="text-xs font-medium tabular-nums">{formatCount(zapCount)}</span>
							)}
						</Button>
					</TooltipTrigger>
					<TooltipContent>
						{userHasZapped ? 'You zapped this' : currentUser ? 'Zap' : 'Log in to zap'}
					</TooltipContent>
				</Tooltip>
			)}

			{shareAction ??
				(showShareButton && sharePath && (
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								type="button"
								variant="ghost"
								size={buttonSize}
								onClick={handleShare}
								aria-label="Share"
								className="gap-1 rounded-none px-2 text-xs text-muted-foreground hover:text-info"
							>
								<Share2 className={iconSize} />
								{!compact ? <span className="text-xs font-medium">Share</span> : null}
							</Button>
						</TooltipTrigger>
						<TooltipContent>Copy share link</TooltipContent>
					</Tooltip>
				))}

			{showAnnotateButton && onAnnotateClick && (
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="ghost"
							size={buttonSize}
							onClick={onAnnotateClick}
							className="gap-1 rounded-none px-2 text-xs text-primary hover:text-primary"
						>
							<PencilLine className={iconSize} />
							{!compact && <span className="text-xs font-medium">Annotate</span>}
						</Button>
					</TooltipTrigger>
					<TooltipContent>Add comment annotation</TooltipContent>
				</Tooltip>
			)}

			{/* Comment/Reply Button */}
			{showCommentButton && onReplyClick && (
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="ghost"
							size={buttonSize}
							onClick={onReplyClick}
							aria-label="Reply"
							className="gap-1 rounded-none px-2 text-xs text-muted-foreground hover:text-ok"
						>
							<MessageCircle className={iconSize} />
							{displayedComments === undefined ? (
								!compact && counts.comments !== undefined ? (
									<span role="img" aria-label="Comment count unavailable" className="tabular-nums">
										—
									</span>
								) : !compact ? (
									<span className="text-xs font-medium">Reply</span>
								) : (
									<span className="sr-only">Comment count unavailable</span>
								)
							) : displayedComments > 0 ? (
								<span className="text-xs font-medium tabular-nums">
									{formatCount(displayedComments)}
								</span>
							) : !compact ? (
								<span className="text-xs font-medium">Reply</span>
							) : null}
						</Button>
					</TooltipTrigger>
					<TooltipContent>
						Reply
						{!loadCounts && commentCount === undefined
							? ` · ${describeCount(counts.comments)}`
							: ''}
					</TooltipContent>
				</Tooltip>
			)}
		</div>
	)
}
