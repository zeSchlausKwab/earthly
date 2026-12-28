import type * as maplibregl from 'maplibre-gl'
import type { FeatureCollection, Point } from 'geojson'

export const STAGE_MARKUP_ICON_NAMES = [
	'x',
	'lock',
	'eye',
	'alert',
	'crosshair',
	'ship',
	'plane',
	'explosion',
	'anchor',
	'radar',
	'check',
] as const

export type StageMarkupIconName = (typeof STAGE_MARKUP_ICON_NAMES)[number]

const ICON_NAME_SET = new Set<string>(STAGE_MARKUP_ICON_NAMES)

export function isStageMarkupIconName(value: unknown): value is StageMarkupIconName {
	return typeof value === 'string' && ICON_NAME_SET.has(value)
}

/**
 * Crisp 24x24 vector SVG definitions for every supported geo-anchored status icon.
 * Mirrors the synchronous Canvas 2D geometry rendered into MapLibre's 2x sprite atlas.
 */
export const STAGE_MARKUP_ICON_SVGS: Readonly<Record<StageMarkupIconName, string>> = Object.freeze({
	x: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>',
	lock: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="9.5" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/><circle cx="12" cy="15.5" r="1.3" fill="currentColor" stroke="none"/></svg>',
	eye: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12s3.8-6 9.5-6 9.5 6 9.5 6-3.8 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>',
	alert:
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 21 19.5H3L12 3.5Z"/><line x1="12" y1="9.5" x2="12" y2="14"/><circle cx="12" cy="16.9" r="1.15" fill="currentColor" stroke="none"/></svg>',
	crosshair:
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="6.8"/><line x1="12" y1="2.5" x2="12" y2="6.5"/><line x1="12" y1="17.5" x2="12" y2="21.5"/><line x1="2.5" y1="12" x2="6.5" y2="12"/><line x1="17.5" y1="12" x2="21.5" y2="12"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/></svg>',
	ship: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M2.5 14.5h19l-2.3 4.2H4.8L2.5 14.5Z"/><path d="M6.5 13.5v-3.2h4V7.5h3.2v2.8h3.8v3.2H6.5Z"/><rect x="11.4" y="4.5" width="1.4" height="3.2" rx="0.5"/></svg>',
	plane:
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.5 14.1 9l6.9 3.6v2.2l-6.9-1.7v4.7l2.5 1.8V21l-4.6-1.2L7.4 21v-1.4l2.5-1.8v-4.7L3 14.8v-2.2L9.9 9 12 2.5Z"/></svg>',
	explosion:
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><polygon points="12,2.2 14.6,7.4 20.2,5.6 17.2,10.6 21.8,13.6 16.2,15 17.6,20.8 12.2,17.2 7.2,21.2 8.2,15.4 2.4,14.2 6.8,10.6 4.2,5.4 9.6,7.4"/></svg>',
	anchor:
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5.5" r="2.2"/><line x1="12" y1="7.7" x2="12" y2="19.5"/><line x1="8" y1="11" x2="16" y2="11"/><path d="M5 13.5a7 7 0 0 0 14 0"/><polyline points="3.5,14.8 5,13.2 6.8,14.8"/><polyline points="17.2,14.8 19,13.2 20.5,14.8"/></svg>',
	radar:
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.6"/><line x1="12" y1="12" x2="18.2" y2="6.2"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="16.2" cy="14.5" r="1.4" fill="currentColor" stroke="none"/></svg>',
	check:
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="5.2,12.6 10,17.4 19,7.2"/></svg>',
})

export interface StageIconBadgePalette {
	readonly badgeFill: string
	readonly badgeStroke: string
	readonly iconColor: string
}

/** 2x Retina icon badge sprite dimensions (80x80 raster px @ pixelRatio 2 = 40x40 logical px). */
const ICON_PIXEL_RATIO = 2
const BADGE_SPRITE_RASTER_PX = 80
const STAGE_ICON_IMAGE_PREFIX = 'earthly-stage-icon:'

interface StageRasterImage {
	readonly width: number
	readonly height: number
	readonly data: Uint8ClampedArray
}

const badgeImageCache = new Map<string, StageRasterImage>()

export function parseHexColor(input: string): readonly [number, number, number] | null {
	const trimmed = input.trim()
	if (!trimmed.startsWith('#')) return null
	const hex = trimmed.slice(1)
	if (hex.length === 3 || hex.length === 4) {
		const r = Number.parseInt(`${hex[0]}${hex[0]}`, 16)
		const g = Number.parseInt(`${hex[1]}${hex[1]}`, 16)
		const b = Number.parseInt(`${hex[2]}${hex[2]}`, 16)
		if ([r, g, b].some(Number.isNaN)) return null
		return [r, g, b]
	}
	if (hex.length === 6 || hex.length === 8) {
		const r = Number.parseInt(hex.slice(0, 2), 16)
		const g = Number.parseInt(hex.slice(2, 4), 16)
		const b = Number.parseInt(hex.slice(4, 6), 16)
		if ([r, g, b].some(Number.isNaN)) return null
		return [r, g, b]
	}
	return null
}

function channelToLinear(channel: number): number {
	const s = channel / 255
	return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function relativeLuminance(rgb: readonly [number, number, number]): number {
	return (
		0.2126 * channelToLinear(rgb[0]) +
		0.7152 * channelToLinear(rgb[1]) +
		0.0722 * channelToLinear(rgb[2])
	)
}

function contrastRatioHex(colorA: string, colorB: string): number | null {
	const rgbA = parseHexColor(colorA)
	const rgbB = parseHexColor(colorB)
	if (!rgbA || !rgbB) return null
	const lA = relativeLuminance(rgbA)
	const lB = relativeLuminance(rgbB)
	const lighter = Math.max(lA, lB)
	const darker = Math.min(lA, lB)
	return (lighter + 0.05) / (darker + 0.05)
}

function toHexByte(value: number): string {
	return Math.max(0, Math.min(255, Math.round(value)))
		.toString(16)
		.padStart(2, '0')
}

/**
 * Blend a hex color toward pure white for luminous 3-pass neon cores.
 * Falls back to `'#ffffff'` for non-hex CSS strings.
 */
export function blendColorTowardWhite(color: string, amount = 0.72): string {
	const rgb = parseHexColor(color)
	if (!rgb) return '#ffffff'
	const k = Math.max(0, Math.min(1, amount))
	const r = rgb[0] + (255 - rgb[0]) * k
	const g = rgb[1] + (255 - rgb[1]) * k
	const b = rgb[2] + (255 - rgb[2]) * k
	return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`
}

/**
 * Compute a high-contrast circular badge + glyph palette for a geo-anchored icon
 * so the symbol stays legible over both light vector maps and satellite imagery.
 */
export function resolveStageIconPalette(
	accentColor: string,
	explicitIconColor?: string,
): StageIconBadgePalette {
	const darkSlate = '#0f172a'
	const crispWhite = '#ffffff'

	if (!explicitIconColor) {
		const contrastWithWhite = contrastRatioHex(accentColor, crispWhite)
		const iconColor = contrastWithWhite !== null && contrastWithWhite < 2.8 ? darkSlate : crispWhite
		const badgeStroke =
			contrastWithWhite !== null && contrastWithWhite < 1.35 ? darkSlate : crispWhite
		return { badgeFill: accentColor, badgeStroke, iconColor }
	}

	const directContrast = contrastRatioHex(accentColor, explicitIconColor)
	if (directContrast === null || directContrast >= 3.2) {
		const accentWhiteContrast = contrastRatioHex(accentColor, crispWhite)
		return {
			badgeFill: accentColor,
			badgeStroke:
				accentWhiteContrast !== null && accentWhiteContrast < 1.35 ? darkSlate : crispWhite,
			iconColor: explicitIconColor,
		}
	}

	const vsDark = contrastRatioHex(explicitIconColor, darkSlate) ?? 10
	const vsWhite = contrastRatioHex(explicitIconColor, crispWhite) ?? 1
	return {
		badgeFill: vsDark >= vsWhite ? darkSlate : crispWhite,
		badgeStroke: accentColor,
		iconColor: explicitIconColor,
	}
}

export function stageMarkupIconImageId(
	icon: StageMarkupIconName,
	palette: StageIconBadgePalette,
): string {
	return `${STAGE_ICON_IMAGE_PREFIX}${icon}:${palette.badgeFill}:${palette.badgeStroke}:${palette.iconColor}`
}

/**
 * Minimal Canvas 2D drawing context subset needed by our vector icon renderer.
 * Avoids `Path2D` so drawing works synchronously in every browser and test mock.
 */
export interface IconCanvasContext2D {
	fillStyle: string | CanvasGradient | CanvasPattern
	strokeStyle: string | CanvasGradient | CanvasPattern
	lineWidth: number
	lineCap: CanvasLineCap
	lineJoin: CanvasLineJoin
	shadowColor: string
	shadowBlur: number
	shadowOffsetY: number
	save(): void
	restore(): void
	translate(x: number, y: number): void
	scale(x: number, y: number): void
	beginPath(): void
	closePath(): void
	moveTo(x: number, y: number): void
	lineTo(x: number, y: number): void
	quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void
	arc(
		x: number,
		y: number,
		radius: number,
		startAngle: number,
		endAngle: number,
		counterclockwise?: boolean,
	): void
	rect(x: number, y: number, w: number, h: number): void
	fill(): void
	stroke(): void
}

function drawRoundedRect(
	ctx: IconCanvasContext2D,
	x: number,
	y: number,
	w: number,
	h: number,
	r: number,
): void {
	const radius = Math.min(r, w / 2, h / 2)
	ctx.beginPath()
	ctx.moveTo(x + radius, y)
	ctx.lineTo(x + w - radius, y)
	ctx.quadraticCurveTo(x + w, y, x + w, y + radius)
	ctx.lineTo(x + w, y + h - radius)
	ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h)
	ctx.lineTo(x + radius, y + h)
	ctx.quadraticCurveTo(x, y + h, x, y + h - radius)
	ctx.lineTo(x, y + radius)
	ctx.quadraticCurveTo(x, y, x + radius, y)
	ctx.closePath()
}

function drawPolygon(
	ctx: IconCanvasContext2D,
	points: readonly (readonly [number, number])[],
): void {
	const first = points[0]
	if (!first) return
	ctx.beginPath()
	ctx.moveTo(first[0], first[1])
	for (let i = 1; i < points.length; i += 1) {
		const pt = points[i]
		if (pt) ctx.lineTo(pt[0], pt[1])
	}
	ctx.closePath()
}

/**
 * Draw one crisp vector status symbol in a 24x24 coordinate space onto `ctx`.
 */
export function drawStageMarkupIconGlyph(
	ctx: IconCanvasContext2D,
	icon: StageMarkupIconName,
	color: string,
): void {
	ctx.save()
	ctx.fillStyle = color
	ctx.strokeStyle = color
	ctx.lineCap = 'round'
	ctx.lineJoin = 'round'

	switch (icon) {
		case 'x': {
			ctx.lineWidth = 3.1
			ctx.beginPath()
			ctx.moveTo(6.2, 6.2)
			ctx.lineTo(17.8, 17.8)
			ctx.moveTo(17.8, 6.2)
			ctx.lineTo(6.2, 17.8)
			ctx.stroke()
			break
		}
		case 'lock': {
			ctx.lineWidth = 2.3
			// Shackle arch
			ctx.beginPath()
			ctx.moveTo(8, 11)
			ctx.lineTo(8, 7.6)
			ctx.arc(12, 7.6, 4, Math.PI, 0, false)
			ctx.lineTo(16, 11)
			ctx.stroke()
			// Padlock body
			drawRoundedRect(ctx, 5, 10.8, 14, 9.6, 2.1)
			ctx.stroke()
			// Keyhole dot
			ctx.beginPath()
			ctx.arc(12, 15.5, 1.4, 0, Math.PI * 2)
			ctx.fill()
			break
		}
		case 'eye': {
			ctx.lineWidth = 2.2
			ctx.beginPath()
			ctx.moveTo(2.5, 12)
			ctx.quadraticCurveTo(12, 4.2, 21.5, 12)
			ctx.quadraticCurveTo(12, 19.8, 2.5, 12)
			ctx.closePath()
			ctx.stroke()
			ctx.beginPath()
			ctx.arc(12, 12, 3.1, 0, Math.PI * 2)
			ctx.fill()
			break
		}
		case 'alert': {
			ctx.lineWidth = 2.2
			drawPolygon(ctx, [
				[12, 3.6],
				[20.8, 19.4],
				[3.2, 19.4],
			])
			ctx.stroke()
			ctx.lineWidth = 2.4
			ctx.beginPath()
			ctx.moveTo(12, 9.2)
			ctx.lineTo(12, 14.1)
			ctx.stroke()
			ctx.beginPath()
			ctx.arc(12, 16.9, 1.25, 0, Math.PI * 2)
			ctx.fill()
			break
		}
		case 'crosshair': {
			ctx.lineWidth = 2.1
			ctx.beginPath()
			ctx.arc(12, 12, 6.7, 0, Math.PI * 2)
			ctx.stroke()
			ctx.beginPath()
			ctx.moveTo(12, 2.6)
			ctx.lineTo(12, 6.6)
			ctx.moveTo(12, 17.4)
			ctx.lineTo(12, 21.4)
			ctx.moveTo(2.6, 12)
			ctx.lineTo(6.6, 12)
			ctx.moveTo(17.4, 12)
			ctx.lineTo(21.4, 12)
			ctx.stroke()
			ctx.beginPath()
			ctx.arc(12, 12, 1.6, 0, Math.PI * 2)
			ctx.fill()
			break
		}
		case 'ship': {
			// Sleek naval warship hull
			drawPolygon(ctx, [
				[2.4, 14.4],
				[21.6, 14.4],
				[19.2, 18.8],
				[4.8, 18.8],
			])
			ctx.fill()
			// Stepped bridge & superstructure
			drawPolygon(ctx, [
				[6.4, 13.4],
				[6.4, 10.2],
				[10.2, 10.2],
				[10.2, 7.6],
				[13.8, 7.6],
				[13.8, 10.2],
				[17.4, 10.2],
				[17.4, 13.4],
			])
			ctx.fill()
			// Mast
			ctx.beginPath()
			ctx.rect(11.3, 4.4, 1.4, 3.4)
			ctx.fill()
			break
		}
		case 'plane': {
			drawPolygon(ctx, [
				[12, 2.4],
				[14.1, 8.8],
				[21, 12.6],
				[21, 14.8],
				[14.1, 13.1],
				[14.1, 17.8],
				[16.6, 19.6],
				[16.6, 21.1],
				[12, 19.8],
				[7.4, 21.1],
				[7.4, 19.6],
				[9.9, 17.8],
				[9.9, 13.1],
				[3, 14.8],
				[3, 12.6],
				[9.9, 8.8],
			])
			ctx.fill()
			break
		}
		case 'explosion': {
			drawPolygon(ctx, [
				[12, 2.2],
				[14.6, 7.4],
				[20.2, 5.6],
				[17.2, 10.6],
				[21.8, 13.6],
				[16.2, 15],
				[17.6, 20.8],
				[12.2, 17.2],
				[7.2, 21.2],
				[8.2, 15.4],
				[2.4, 14.2],
				[6.8, 10.6],
				[4.2, 5.4],
				[9.6, 7.4],
			])
			ctx.fill()
			break
		}
		case 'anchor': {
			ctx.lineWidth = 2.2
			ctx.beginPath()
			ctx.arc(12, 5.5, 2.1, 0, Math.PI * 2)
			ctx.stroke()
			ctx.beginPath()
			ctx.moveTo(12, 7.6)
			ctx.lineTo(12, 19.4)
			ctx.moveTo(8, 11)
			ctx.lineTo(16, 11)
			ctx.stroke()
			ctx.beginPath()
			ctx.arc(12, 12.8, 6.8, Math.PI * 0.08, Math.PI * 0.92, false)
			ctx.stroke()
			ctx.beginPath()
			ctx.moveTo(3.8, 15.2)
			ctx.lineTo(5.3, 13.4)
			ctx.lineTo(7.1, 15.1)
			ctx.moveTo(16.9, 15.1)
			ctx.lineTo(18.7, 13.4)
			ctx.lineTo(20.2, 15.2)
			ctx.stroke()
			break
		}
		case 'radar': {
			ctx.lineWidth = 2
			ctx.beginPath()
			ctx.arc(12, 12, 8.4, 0, Math.PI * 2)
			ctx.stroke()
			ctx.beginPath()
			ctx.arc(12, 12, 4.6, 0, Math.PI * 2)
			ctx.stroke()
			ctx.lineWidth = 2.3
			ctx.beginPath()
			ctx.moveTo(12, 12)
			ctx.lineTo(18.2, 6.2)
			ctx.stroke()
			ctx.beginPath()
			ctx.arc(12, 12, 1.5, 0, Math.PI * 2)
			ctx.fill()
			ctx.beginPath()
			ctx.arc(16.2, 14.6, 1.4, 0, Math.PI * 2)
			ctx.fill()
			break
		}
		case 'check': {
			ctx.lineWidth = 3.1
			ctx.beginPath()
			ctx.moveTo(5.2, 12.6)
			ctx.lineTo(10, 17.4)
			ctx.lineTo(19, 7.2)
			ctx.stroke()
			break
		}
	}

	ctx.restore()
}

/**
 * Draw the complete circular badge + crisp 2x vector icon synchronously onto a
 * `BADGE_SPRITE_RASTER_PX` square Canvas 2D context.
 */
export function drawStageIconBadgeToContext(
	ctx: IconCanvasContext2D,
	icon: StageMarkupIconName,
	palette: StageIconBadgePalette,
): void {
	const size = BADGE_SPRITE_RASTER_PX
	const center = size / 2
	const badgeRadius = 29

	// Soft drop shadow + circular badge fill
	ctx.save()
	ctx.shadowColor = 'rgba(15, 23, 42, 0.42)'
	ctx.shadowBlur = 10
	ctx.shadowOffsetY = 3
	ctx.beginPath()
	ctx.arc(center, center, badgeRadius, 0, Math.PI * 2)
	ctx.fillStyle = palette.badgeFill
	ctx.fill()
	ctx.restore()

	// Crisp outer border ring
	ctx.save()
	ctx.beginPath()
	ctx.arc(center, center, badgeRadius, 0, Math.PI * 2)
	ctx.lineWidth = 4.4
	ctx.strokeStyle = palette.badgeStroke
	ctx.stroke()
	ctx.restore()

	// Centered 24x24 vector glyph scaled onto 36x36 raster px (18x18 logical px)
	const glyphRasterSize = 36
	const glyphScale = glyphRasterSize / 24
	const glyphOffset = (size - glyphRasterSize) / 2
	ctx.save()
	ctx.translate(glyphOffset, glyphOffset)
	ctx.scale(glyphScale, glyphScale)
	drawStageMarkupIconGlyph(ctx, icon, palette.iconColor)
	ctx.restore()
}

function renderStageIconBadgeImage(
	icon: StageMarkupIconName,
	palette: StageIconBadgePalette,
): StageRasterImage {
	const key = stageMarkupIconImageId(icon, palette)
	const cached = badgeImageCache.get(key)
	if (cached) return cached

	if (typeof document !== 'undefined') {
		const canvas = document.createElement('canvas')
		canvas.width = BADGE_SPRITE_RASTER_PX
		canvas.height = BADGE_SPRITE_RASTER_PX
		const ctx = canvas.getContext('2d')
		if (ctx) {
			drawStageIconBadgeToContext(ctx, icon, palette)
			const imageData = ctx.getImageData(0, 0, BADGE_SPRITE_RASTER_PX, BADGE_SPRITE_RASTER_PX)
			badgeImageCache.set(key, imageData)
			return imageData
		}
	}

	// Headless non-DOM fallback (e.g., Bun unit tests) — never cached across DOM availability.
	return {
		width: 2,
		height: 2,
		data: new Uint8ClampedArray(16).fill(255),
	}
}

/**
 * Synchronously register all icon badge sprites referenced by `icons` on `map`.
 * Safe to call on every deterministic `seek()` frame: already-registered images
 * short-circuit via `map.hasImage()`, while style resets re-register immediately.
 */
export function ensureStageMarkupIconImages(
	map: maplibregl.Map,
	icons: FeatureCollection<Point>,
): void {
	if (icons.features.length === 0) return
	if (typeof map.hasImage !== 'function' || typeof map.addImage !== 'function') return

	const seen = new Set<string>()
	for (const feature of icons.features) {
		const props = feature.properties as Record<string, unknown> | null
		const imageId = typeof props?.iconImage === 'string' ? props.iconImage : null
		const icon = props?.icon
		if (!imageId || !isStageMarkupIconName(icon) || seen.has(imageId)) continue
		seen.add(imageId)

		try {
			if (map.hasImage(imageId)) continue
			const palette: StageIconBadgePalette = {
				badgeFill: typeof props?.badgeFill === 'string' ? props.badgeFill : '#0f172a',
				badgeStroke: typeof props?.badgeStroke === 'string' ? props.badgeStroke : '#ffffff',
				iconColor: typeof props?.iconColor === 'string' ? props.iconColor : '#ffffff',
			}
			const raster = renderStageIconBadgeImage(icon, palette)
			map.addImage(imageId, raster, { pixelRatio: ICON_PIXEL_RATIO, sdf: false })
		} catch {
			// Skip image registration failures rather than aborting frame capture.
		}
	}
}
