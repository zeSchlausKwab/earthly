import { ExternalLink, Film, Play, Video } from 'lucide-react'
import { useState, type VideoHTMLAttributes } from 'react'
import type { VideoEmbed } from '@/lib/markdown/videoEmbeds'
import { cn } from '@/lib/utils'

export interface CompanionVideoEmbedProps {
	embed: VideoEmbed
	/** Optional visible caption or authored Markdown link label. */
	title?: string
	/** Optional eyebrow label (e.g. from `Video:` prefix). */
	label?: string
	/**
	 * Set true only for above-the-fold videos. Defaults to false so below-the-fold
	 * `<video>` elements apply `loading="lazy"` (and omit `loading` when eager).
	 */
	eager?: boolean
	className?: string
}

type LazyVideoAttributes = VideoHTMLAttributes<HTMLVideoElement> & {
	loading?: 'lazy'
}

function formatProviderBadge(embed: VideoEmbed): string {
	if (embed.kind === 'youtube') {
		return embed.isShorts ? 'YouTube Shorts' : 'YouTube'
	}
	if (embed.kind === 'direct-video') {
		if (embed.provider === 'blossom') return 'Blossom Video'
		if (embed.provider === 'nostr-media') return 'Nostr Video'
		return 'Video'
	}
	return embed.providerLabel
}

function formatExternalActionLabel(embed: VideoEmbed): string {
	if (embed.kind === 'youtube') return 'Open on YouTube'
	if (embed.kind === 'direct-video') return 'Open video'
	if (embed.provider === 'x') return 'Watch on X'
	if (embed.provider === 'tiktok') return 'Watch on TikTok'
	return 'Open on Nostr'
}

function formatHostCaption(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./i, '')
	} catch {
		return url
	}
}

/**
 * Shared companion video embed for Story and Time Map Markdown.
 *
 * - YouTube / Shorts: privacy-respecting click-to-load facade (`<button type="button">`
 *   with poster thumbnail and high-contrast `:focus-visible`) that mounts the
 *   `youtube-nocookie.com` `<iframe>` ONLY after user click. Never disables iframe
 *   scrolling or clips the iframe with `overflow: hidden`.
 * - Direct video (MP4/WebM/MOV/Blossom): native `<video controls preload="metadata" playsInline>`
 *   with explicit integer `width`/`height` (800x450 landscape, 360x640 portrait) and
 *   `loading="lazy"` on below-the-fold videos. Never autoplays with sound.
 * - NIP-71 / X / TikTok: clean editorial link card with zero third-party tracking scripts.
 */
export function CompanionVideoEmbed({
	embed,
	title,
	label,
	eager = false,
	className,
}: CompanionVideoEmbedProps) {
	const [iframeLoaded, setIframeLoaded] = useState(false)
	const [thumbnailFailed, setThumbnailFailed] = useState(false)
	const [playbackError, setPlaybackError] = useState(false)

	const cleanTitle = title?.trim() || undefined
	const formattedEyebrow = label ? `${label.charAt(0).toUpperCase()}${label.slice(1)}` : undefined
	const isPortrait = embed.aspect === 'portrait'
	const providerBadge = formatProviderBadge(embed)
	const externalAction = formatExternalActionLabel(embed)
	const hostCaption = formatHostCaption(embed.url)

	if (embed.kind === 'video-card') {
		const cardHeading =
			cleanTitle ??
			(embed.handle
				? `Companion video by ${embed.handle}`
				: `Companion video on ${embed.providerLabel}`)

		return (
			<figure
				data-video-embed={embed.kind}
				data-video-provider={embed.provider}
				data-video-aspect={embed.aspect}
				className={cn('my-2 rounded-[2px] border border-border bg-card text-foreground', className)}
			>
				{formattedEyebrow && (
					<div className="border-b border-border bg-muted/40 px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
						{formattedEyebrow}
					</div>
				)}
				<div className="flex flex-wrap items-center gap-3 px-3 py-2.5">
					<span
						aria-hidden="true"
						className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[2px] border border-primary/35 bg-primary/10 text-primary"
					>
						<Film className="h-4 w-4" aria-hidden="true" />
					</span>
					<div className="min-w-0 flex-1 space-y-0.5">
						<div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
							<span>{providerBadge}</span>
							{isPortrait && (
								<span className="rounded-[2px] border border-border bg-muted px-1 py-0.5 text-[9px] text-foreground">
									9:16
								</span>
							)}
							{embed.handle && (
								<span className="normal-case tracking-normal text-foreground/80">
									{embed.handle}
								</span>
							)}
						</div>
						<figcaption className="truncate text-sm font-medium text-foreground">
							{cardHeading}
						</figcaption>
						<div className="truncate font-mono text-[11px] text-muted-foreground">
							{embed.nostrUri
								? `Nostr reference · ${hostCaption}`
								: `External companion video · ${hostCaption}`}
						</div>
					</div>
					<a
						href={embed.url}
						target="_blank"
						rel="noopener noreferrer"
						className="inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-[2px] border border-border bg-secondary px-2.5 py-1.5 font-mono text-[11px] font-semibold text-foreground hover:border-primary/60 hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
					>
						<span>{externalAction}</span>
						{cleanTitle && <span className="sr-only">: {cleanTitle}</span>}
						<ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
					</a>
				</div>
			</figure>
		)
	}

	if (embed.kind === 'youtube') {
		const mediaNoun = embed.isShorts ? 'YouTube Short' : 'YouTube video'
		const playVisibleLabel = embed.isShorts ? 'Play YouTube Short' : 'Play YouTube video'
		const playAccessibleName = cleanTitle ? `${playVisibleLabel}: ${cleanTitle}` : playVisibleLabel
		const posterAlt = cleanTitle
			? `${mediaNoun} thumbnail: ${cleanTitle}`
			: `${mediaNoun} poster thumbnail (${embed.videoId})`
		const iframeTitle = cleanTitle
			? `${mediaNoun}: ${cleanTitle}`
			: `${mediaNoun} (${embed.videoId})`

		return (
			<figure
				data-video-embed={embed.kind}
				data-video-provider={embed.provider}
				data-video-aspect={embed.aspect}
				className={cn('my-2 rounded-[2px] border border-border bg-card text-foreground', className)}
			>
				{formattedEyebrow && (
					<div className="border-b border-border bg-muted/40 px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
						{formattedEyebrow}
					</div>
				)}
				<div className={cn('w-full bg-neutral-950', isPortrait && 'flex justify-center px-3 py-2')}>
					<div
						className={cn(
							'relative w-full',
							isPortrait ? 'max-w-[240px] aspect-[9/16]' : 'aspect-[16/9]',
						)}
					>
						{iframeLoaded ? (
							<iframe
								src={embed.embedUrl}
								title={iframeTitle}
								className="block h-full w-full border-0"
								allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
								allowFullScreen
								referrerPolicy="strict-origin-when-cross-origin"
							/>
						) : (
							<button
								type="button"
								onClick={() => setIframeLoaded(true)}
								aria-label={playAccessibleName}
								className="group relative block h-full w-full cursor-pointer border-0 bg-neutral-950 p-0 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
							>
								<span className="pointer-events-none absolute inset-0 block overflow-hidden bg-neutral-950">
									{!thumbnailFailed ? (
										<img
											src={embed.thumbnailUrl}
											alt={posterAlt}
											loading="lazy"
											width={isPortrait ? 360 : 480}
											height={isPortrait ? 640 : 360}
											onError={() => setThumbnailFailed(true)}
											className="h-full w-full object-cover opacity-85 motion-safe:transition-opacity group-hover:opacity-95"
										/>
									) : (
										<span className="flex h-full w-full items-center justify-center bg-neutral-900 text-neutral-400">
											<Video className="h-10 w-10" aria-hidden="true" />
										</span>
									)}
									<span
										aria-hidden="true"
										className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-black/20"
									/>
								</span>
								<span className="relative z-10 flex h-full w-full flex-col items-center justify-center gap-2 px-3 text-center">
									<span
										aria-hidden="true"
										className="flex h-12 w-12 items-center justify-center rounded-full border border-white/35 bg-black/75 text-primary shadow-md motion-safe:transition-transform group-hover:scale-105"
									>
										<Play className="ml-0.5 h-5 w-5 fill-current" aria-hidden="true" />
									</span>
									<span className="rounded-[2px] border border-white/25 bg-black/80 px-2.5 py-1 font-mono text-[11px] font-semibold tracking-wide text-white">
										{playVisibleLabel}
									</span>
									<span className="text-[11px] text-white/80">
										Privacy embed · loads YouTube on click
									</span>
								</span>
							</button>
						)}
					</div>
				</div>
				<figcaption className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/40 px-3 py-2 text-xs">
					<div className="flex min-w-0 flex-1 items-center gap-2">
						<span className="shrink-0 rounded-[2px] border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
							{providerBadge}
						</span>
						{isPortrait && (
							<span className="shrink-0 font-mono text-[10px] text-muted-foreground">9:16</span>
						)}
						<span className="truncate font-medium text-foreground">
							{cleanTitle ?? hostCaption}
						</span>
					</div>
					<a
						href={embed.url}
						target="_blank"
						rel="noopener noreferrer"
						className="inline-flex min-h-6 shrink-0 items-center gap-1 rounded-[2px] px-1.5 py-0.5 font-mono text-[11px] font-medium text-info underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
					>
						<span>{externalAction}</span>
						{cleanTitle && <span className="sr-only">: {cleanTitle}</span>}
						<ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
					</a>
				</figcaption>
			</figure>
		)
	}

	// Direct video (MP4 / WebM / MOV / M4V / Blossom / Nostr video host)
	const videoWidth = isPortrait ? 360 : 800
	const videoHeight = isPortrait ? 640 : 450
	const lazyVideoProps: LazyVideoAttributes = eager ? {} : { loading: 'lazy' }

	return (
		<figure
			data-video-embed={embed.kind}
			data-video-provider={embed.provider}
			data-video-aspect={embed.aspect}
			className={cn('my-2 rounded-[2px] border border-border bg-card text-foreground', className)}
		>
			{formattedEyebrow && (
				<div className="border-b border-border bg-muted/40 px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
					{formattedEyebrow}
				</div>
			)}
			<div className={cn('w-full bg-neutral-950', isPortrait && 'flex justify-center px-3 py-2')}>
				{playbackError ? (
					<div className="flex w-full flex-col items-center justify-center gap-2 px-4 py-6 text-center text-xs text-neutral-300">
						<Video className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
						<p>Unable to play this video inline.</p>
						<a
							href={embed.url}
							target="_blank"
							rel="noopener noreferrer"
							className="inline-flex min-h-7 items-center gap-1 rounded-[2px] border border-border bg-secondary px-2.5 py-1 font-mono text-[11px] text-foreground hover:border-primary/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
						>
							<span>{externalAction}</span>
							<ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
						</a>
					</div>
				) : (
					<div className={cn('w-full', isPortrait && 'max-w-[240px]')}>
						<video
							controls
							preload="metadata"
							playsInline
							width={videoWidth}
							height={videoHeight}
							aria-label={cleanTitle}
							onError={() => setPlaybackError(true)}
							className={cn(
								'block h-auto w-full bg-black object-contain',
								isPortrait ? 'aspect-[9/16] max-h-[426px]' : 'aspect-[16/9] max-h-[380px]',
							)}
							{...lazyVideoProps}
						>
							<source
								src={embed.url}
								{...(embed.mime ? { type: embed.mime } : {})}
								onError={() => setPlaybackError(true)}
							/>
							<track kind="captions" />
							Your browser does not support inline video playback.
						</video>
					</div>
				)}
			</div>
			<figcaption className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/40 px-3 py-2 text-xs">
				<div className="flex min-w-0 flex-1 items-center gap-2">
					<span className="shrink-0 rounded-[2px] border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
						{providerBadge}
					</span>
					{isPortrait && (
						<span className="shrink-0 font-mono text-[10px] text-muted-foreground">9:16</span>
					)}
					<span className="truncate font-medium text-foreground">{cleanTitle ?? hostCaption}</span>
				</div>
				<a
					href={embed.url}
					target="_blank"
					rel="noopener noreferrer"
					className="inline-flex min-h-6 shrink-0 items-center gap-1 rounded-[2px] px-1.5 py-0.5 font-mono text-[11px] font-medium text-info underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
				>
					<span>{externalAction}</span>
					{cleanTitle && <span className="sr-only">: {cleanTitle}</span>}
					<ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
				</a>
			</figcaption>
		</figure>
	)
}
