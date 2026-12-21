import type { Signer } from 'blossom-client-sdk'
import { Image as ImageIcon, Loader2, Package, Sparkles, Upload, X } from 'lucide-react'
import { nip19, type NostrEvent } from 'nostr-tools'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { getBlossomServerUrl } from '@/features/geo-editor/constants'
import { registerCustomSymbols } from '@/features/geo-editor/icons'
import {
	BLOSSOM_NAMESPACE,
	EMOJI_NAMESPACE,
	getDisplayIconSvg,
	isBlossomDisplayIcon,
	isBundledDisplayIcon,
	isEmojiDisplayIcon,
	lucideIconId,
} from '@/features/geo-editor/icons/displayIcon'
import { LUCIDE_ICON_NAMES } from '@/features/geo-editor/icons/lucideIcons'
import { useEditorStore } from '@/features/geo-editor/store'
import type { CollectionMeta } from '@/features/geo-editor/types'
import { uploadBlobWithBlossyV02Compat } from '@/lib/blossom/uploadCompat'
import {
	BLOSSOM_SHA256_RE,
	BUILTIN_SYMBOL_PACKS,
	CUSTOM_SHORTCODE_RE,
	type CustomSymbolEntry,
	EARTHLY_SYMBOLS_PROPERTY,
	isValidCustomSymbolUrl,
	MAX_CUSTOM_SVG_BYTES,
	mergeCustomSymbols,
	NIP30_EMOJI_SET_KIND,
	parseDatasetCustomSymbols,
	parseNip30EmojiSetEvent,
	type SymbolPack,
	sanitizeSvgForRasterization,
} from '@/lib/geo/symbolPacks'
import { accounts, eventStore, pool, relayAuthOptions } from '@/lib/nostr'
import { readRelayEvents } from '@/lib/nostr/finiteRead'
import { getDatasetEmojiSymbols } from '@/lib/nostr/geo-event'
import { isRelayAllowed, readRelaysFor } from '@/lib/nostr/relay-router'
import { cn } from '@/lib/utils'

export type DisplayIconPickerTab = 'icons' | 'custom' | 'packs'

export const MAX_CUSTOM_PNG_BYTES = 256 * 1024

export interface DisplayIconPickerControlProps {
	/** Current `displayIcon` value (`lucide:<name>`, `emoji:<shortcode>`, or `blossom:<sha256>`), if any. */
	value: string | undefined
	/** Set a new icon id, or clear with `undefined`. */
	onChange: (value: string | undefined) => void
	/** Optional initial tab inside the popover (defaults to `'icons'`). */
	defaultTab?: DisplayIconPickerTab
	/** Optional callback invoked when custom symbols are registered into the open map. */
	onSymbolsRegistered?: (entries: CustomSymbolEntry[]) => void
}

export interface DecodedNip30EmojiSetAddress {
	pubkey: string
	identifier: string
	relays: string[]
}

export type DecodeNip30AddressResult =
	| { ok: true; address: DecodedNip30EmojiSetAddress }
	| { ok: false; error: string }

export type FetchNip30PackResult = { ok: true; pack: SymbolPack } | { ok: false; error: string }

export interface CustomSymbolUploadResult {
	url: string
	sha256: string
	size: number
}

export interface CustomSymbolUploadOptions {
	blossomServer?: string
	signer?: Signer | null
	uploadImpl?: typeof uploadBlobWithBlossyV02Compat
}

export interface FetchNip30PackDeps {
	getReplaceable?: (kind: number, pubkey: string, identifier: string) => NostrEvent | undefined
	readEvents?: typeof readRelayEvents
	getReadRelays?: () => string[]
	allowRelay?: (relay: string) => boolean
}

/** Derive a valid lowercase NIP-30 shortcode suggestion from an uploaded filename. */
export function deriveShortcodeFromFilename(filename: string): string {
	const stem = filename.replace(/\.[^.]+$/u, '').toLowerCase()
	const normalized = stem
		.replace(/[^a-z0-9_-]+/gu, '_')
		.replace(/^[^a-z0-9]+/u, '')
		.replace(/_+$/u, '')
		.slice(0, 48)
	return normalized
}

/** Validate and normalize a user-entered custom symbol shortcode. */
export function validateShortcodeInput(
	raw: string,
): { ok: true; shortcode: string } | { ok: false; error: string } {
	const shortcode = raw.trim().toLowerCase()
	if (!shortcode) {
		return { ok: false, error: 'Enter a shortcode (for example: radar_station).' }
	}
	if (!CUSTOM_SHORTCODE_RE.test(shortcode)) {
		return {
			ok: false,
			error:
				'Use 1–48 lowercase letters, digits, underscores, or hyphens starting with a letter or digit.',
		}
	}
	return { ok: true, shortcode }
}

/** Validate and sanitize an SVG or PNG file before uploading it to Blossom. */
export async function prepareCustomSymbolBlob(
	file: Pick<File, 'name' | 'type' | 'size' | 'text' | 'arrayBuffer'>,
): Promise<
	| { ok: true; blob: Blob; contentType: 'image/svg+xml' | 'image/png' }
	| { ok: false; error: string }
> {
	const lowerName = file.name.toLowerCase()
	const isSvg = file.type === 'image/svg+xml' || lowerName.endsWith('.svg')
	const isPng = file.type === 'image/png' || lowerName.endsWith('.png')

	if (!isSvg && !isPng) {
		return { ok: false, error: 'Choose an SVG (.svg) or PNG (.png) file.' }
	}

	if (isSvg) {
		if (file.size > MAX_CUSTOM_SVG_BYTES) {
			return {
				ok: false,
				error: `SVG must be ${Math.round(MAX_CUSTOM_SVG_BYTES / 1024)} KB or smaller.`,
			}
		}
		try {
			const rawSvg = await file.text()
			const sanitized = sanitizeSvgForRasterization(rawSvg)
			return {
				ok: true,
				blob: new Blob([sanitized], { type: 'image/svg+xml' }),
				contentType: 'image/svg+xml',
			}
		} catch (error) {
			return {
				ok: false,
				error: error instanceof Error ? error.message : 'Invalid SVG file.',
			}
		}
	}

	if (file.size === 0) {
		return { ok: false, error: 'Selected PNG file is empty.' }
	}
	if (file.size > MAX_CUSTOM_PNG_BYTES) {
		return {
			ok: false,
			error: `PNG must be ${Math.round(MAX_CUSTOM_PNG_BYTES / 1024)} KB or smaller.`,
		}
	}
	const buffer = await file.arrayBuffer()
	return {
		ok: true,
		blob: new Blob([buffer], { type: 'image/png' }),
		contentType: 'image/png',
	}
}

/** Upload a sanitized SVG/PNG icon blob to Blossom with Nostr auth and clear error messages. */
export async function uploadCustomSymbolBlob(
	blob: Blob,
	shortcode: string,
	options: CustomSymbolUploadOptions = {},
): Promise<CustomSymbolUploadResult> {
	const activeSigner = accounts.signer
	const signer: Signer | null =
		options.signer !== undefined
			? options.signer
			: activeSigner
				? async (draft) => activeSigner.signEvent(draft)
				: null

	if (!signer) {
		throw new Error('Sign in with a Nostr account to upload custom icons to Blossom.')
	}

	const blossomServer = options.blossomServer ?? getBlossomServerUrl()
	const uploadImpl = options.uploadImpl ?? uploadBlobWithBlossyV02Compat

	try {
		const descriptor = await uploadImpl(blossomServer, blob, {
			signer,
			message: `Upload custom map symbol (${shortcode})`,
			expiration: Math.floor(Date.now() / 1000) + 5 * 60,
		})
		if (!isValidCustomSymbolUrl(descriptor.url)) {
			throw new Error('Blossom server returned a non-HTTPS asset URL.')
		}
		return {
			url: descriptor.url,
			sha256: descriptor.sha256,
			size: descriptor.size ?? blob.size,
		}
	} catch (error) {
		if (error instanceof TypeError) {
			throw new Error('Blossom server is unreachable — check your connection and try again.')
		}
		if (error instanceof Error) throw error
		throw new Error('Could not upload custom icon to Blossom.')
	}
}

/** Merge custom symbols into `collectionMeta.customProperties['earthly:symbols']` cleanly. */
export function registerCustomSymbolsInCollectionMeta(
	collectionMeta: CollectionMeta,
	incoming: readonly CustomSymbolEntry[],
): { nextMeta: CollectionMeta; merged: CustomSymbolEntry[]; addedCount: number } {
	const existing = parseDatasetCustomSymbols(collectionMeta.customProperties)
	const existingShortcodes = new Set(existing.map((entry) => entry.shortcode))
	const merged = mergeCustomSymbols(existing, incoming)
	const addedCount = merged.filter((entry) => !existingShortcodes.has(entry.shortcode)).length

	const nextMeta: CollectionMeta = {
		...collectionMeta,
		customProperties: {
			...collectionMeta.customProperties,
			[EARTHLY_SYMBOLS_PROPERTY]: JSON.stringify(merged),
		},
	}

	return { nextMeta, merged, addedCount }
}

/** Decode and validate a Nostr NIP-30 `kind 30030` Emoji Set `naddr`. */
export function decodeNip30EmojiSetNaddr(rawInput: string): DecodeNip30AddressResult {
	const trimmed = rawInput.trim().replace(/^nostr:/i, '')
	if (!trimmed) {
		return { ok: false, error: 'Paste a Nostr naddr1… pointing to a kind 30030 Emoji Set.' }
	}
	try {
		const decoded = nip19.decode(trimmed)
		if (decoded.type !== 'naddr') {
			return {
				ok: false,
				error: `Expected a NIP-19 naddr for a kind ${NIP30_EMOJI_SET_KIND} Emoji Set.`,
			}
		}
		if (decoded.data.kind !== NIP30_EMOJI_SET_KIND) {
			return {
				ok: false,
				error: `That naddr is kind ${decoded.data.kind}; expected kind ${NIP30_EMOJI_SET_KIND} (NIP-30 Emoji Set).`,
			}
		}
		const identifier = decoded.data.identifier?.trim()
		if (!identifier || !decoded.data.pubkey) {
			return { ok: false, error: 'The naddr is missing a pack identifier or author pubkey.' }
		}
		const relays = (decoded.data.relays ?? []).filter(
			(relay, index, all) =>
				(relay.startsWith('wss://') || relay.startsWith('ws://')) && all.indexOf(relay) === index,
		)
		return {
			ok: true,
			address: {
				pubkey: decoded.data.pubkey,
				identifier,
				relays,
			},
		}
	} catch {
		return { ok: false, error: 'Invalid naddr — paste a valid NIP-19 naddr1… string.' }
	}
}

function selectNewestEvent(events: readonly NostrEvent[]): NostrEvent | null {
	let newest: NostrEvent | null = null
	for (const candidate of events) {
		if (
			!newest ||
			candidate.created_at > newest.created_at ||
			(candidate.created_at === newest.created_at && candidate.id > newest.id)
		) {
			newest = candidate
		}
	}
	return newest
}

/** Fetch and parse a NIP-30 `kind 30030` Emoji Set from local cache or connected relays. */
export async function fetchNip30EmojiSetPack(
	rawInput: string,
	deps: FetchNip30PackDeps = {},
): Promise<FetchNip30PackResult> {
	const decoded = decodeNip30EmojiSetNaddr(rawInput)
	if (!decoded.ok) return decoded

	const { pubkey, identifier, relays: hintRelays } = decoded.address
	const getReplaceable =
		deps.getReplaceable ??
		((kind: number, author: string, dTag: string) => eventStore.getReplaceable(kind, author, dTag))

	let event: NostrEvent | null = getReplaceable(NIP30_EMOJI_SET_KIND, pubkey, identifier) ?? null

	if (!event) {
		const allowRelay = deps.allowRelay ?? isRelayAllowed
		const fallbackRelays = deps.getReadRelays
			? deps.getReadRelays()
			: [...readRelaysFor('content'), ...readRelaysFor('profile')]
		const targetRelays = [...new Set([...hintRelays, ...fallbackRelays])].filter(allowRelay)

		if (targetRelays.length === 0) {
			return {
				ok: false,
				error: 'No connected relays available to fetch that emoji pack.',
			}
		}

		const readEvents = deps.readEvents ?? readRelayEvents
		const results = await readEvents(
			pool,
			targetRelays,
			{
				kinds: [NIP30_EMOJI_SET_KIND],
				authors: [pubkey],
				'#d': [identifier],
			},
			{
				auth: relayAuthOptions(),
				timeoutMs: 6000,
				maxEvents: 10,
			},
		)

		const allEvents = results.flatMap((result) => result.events)
		event = selectNewestEvent(allEvents)

		if (!event) {
			const anyRelaySucceeded = results.some((result) => result.ok)
			return {
				ok: false,
				error: anyRelaySucceeded
					? 'Emoji pack not found on connected relays.'
					: 'Could not reach connected relays to fetch that emoji pack.',
			}
		}
	}

	const pack = parseNip30EmojiSetEvent(event)
	if (!pack) {
		return { ok: false, error: 'Fetched event is not a valid NIP-30 Emoji Set.' }
	}
	if (pack.icons.length === 0) {
		return { ok: false, error: `Pack “${pack.name}” has no valid HTTPS emoji icons.` }
	}
	return {
		ok: true,
		pack: {
			...pack,
			naddr: rawInput.trim().replace(/^nostr:/i, ''),
		},
	}
}

/** Inline-render a bundled icon's SVG (24×24 stroke-based, tinted via currentColor). */
function InlineIconSvg({ iconId, className }: { iconId: string; className?: string }) {
	const svg = getDisplayIconSvg(iconId)
	if (!svg) return null
	return (
		<span
			className={className}
			aria-hidden="true"
			// Trusted content: bundled, build-time-generated Lucide SVG strings only.
			// biome-ignore lint/security/noDangerouslySetInnerHtml: static bundled SVGs
			dangerouslySetInnerHTML={{ __html: svg }}
		/>
	)
}

export interface DisplayIconPickerPanelProps {
	value: string | undefined
	onSelect: (iconId: string) => void
	customSymbols: readonly CustomSymbolEntry[]
	defaultTab?: DisplayIconPickerTab
	onRegisterSymbols: (entries: CustomSymbolEntry[]) => void
}

/**
 * Tabbed icon picker panel (`Icons · Custom · Packs`) rendered inside the
 * DisplayIconPickerControl popover. Exported separately so tests can verify
 * every tab's markup directly without portal indirection.
 */
export function DisplayIconPickerPanel({
	value,
	onSelect,
	customSymbols,
	defaultTab = 'icons',
	onRegisterSymbols,
}: DisplayIconPickerPanelProps) {
	const baseId = useId()
	const searchId = `${baseId}-icon-search`
	const uploadHeadingId = `${baseId}-upload-heading`
	const shortcodeId = `${baseId}-shortcode`
	const shortcodeHintId = `${baseId}-shortcode-hint`
	const fileInputId = `${baseId}-file`
	const sdfSwitchId = `${baseId}-sdf`
	const naddrInputId = `${baseId}-pack-naddr`
	const naddrHintId = `${baseId}-pack-hint`

	const [activeTab, setActiveTab] = useState<DisplayIconPickerTab>(defaultTab)
	const [query, setQuery] = useState('')

	// Custom upload form state
	const [shortcodeInput, setShortcodeInput] = useState('')
	const [selectedFile, setSelectedFile] = useState<File | null>(null)
	const [monochromeSdf, setMonochromeSdf] = useState(true)
	const [uploading, setUploading] = useState(false)
	const [uploadError, setUploadError] = useState<string | null>(null)
	const fileInputRef = useRef<HTMLInputElement>(null)

	// NIP-30 pack import state
	const [naddrInput, setNaddrInput] = useState('')
	const [importingPack, setImportingPack] = useState(false)
	const [packError, setPackError] = useState<string | null>(null)
	const [packStatus, setPackStatus] = useState<string | null>(null)
	const [importedPacks, setImportedPacks] = useState<SymbolPack[]>([])

	const filteredNames = useMemo(() => {
		const needle = query.trim().toLowerCase()
		if (!needle) return [...LUCIDE_ICON_NAMES]
		return LUCIDE_ICON_NAMES.filter((name) => name.includes(needle))
	}, [query])

	const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0] ?? null
		setSelectedFile(file)
		setUploadError(null)
		if (file && !shortcodeInput.trim()) {
			const suggested = deriveShortcodeFromFilename(file.name)
			if (suggested) setShortcodeInput(suggested)
		}
	}

	const handleUploadSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		if (uploading) return
		setUploadError(null)

		const shortcodeCheck = validateShortcodeInput(shortcodeInput)
		if (!shortcodeCheck.ok) {
			setUploadError(shortcodeCheck.error)
			return
		}
		if (!selectedFile) {
			setUploadError('Choose an SVG or PNG file to upload.')
			return
		}

		setUploading(true)
		try {
			const prepared = await prepareCustomSymbolBlob(selectedFile)
			if (!prepared.ok) {
				setUploadError(prepared.error)
				return
			}

			const uploaded = await uploadCustomSymbolBlob(prepared.blob, shortcodeCheck.shortcode)
			const entry: CustomSymbolEntry = {
				shortcode: shortcodeCheck.shortcode,
				url: uploaded.url,
				...(BLOSSOM_SHA256_RE.test(uploaded.sha256) ? { sha256: uploaded.sha256 } : {}),
				sdf: monochromeSdf,
				source: 'blossom',
			}

			onRegisterSymbols([entry])
			const iconId = `${EMOJI_NAMESPACE}:${entry.shortcode}`
			onSelect(iconId)
			setShortcodeInput('')
			setSelectedFile(null)
			if (fileInputRef.current) fileInputRef.current.value = ''
			toast.success(`Uploaded :${entry.shortcode}: to Blossom`)
		} catch (error) {
			const message =
				error instanceof Error ? error.message : 'Could not upload custom icon to Blossom.'
			setUploadError(message)
		} finally {
			setUploading(false)
		}
	}

	const handleImportPackSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		if (importingPack) return
		setPackError(null)
		setPackStatus(null)

		setImportingPack(true)
		try {
			const result = await fetchNip30EmojiSetPack(naddrInput)
			if (!result.ok) {
				setPackError(result.error)
				return
			}

			onRegisterSymbols(result.pack.icons)
			setImportedPacks((prev) => [
				result.pack,
				...prev.filter((existing) => existing.id !== result.pack.id),
			])
			setNaddrInput('')
			const statusText = `Imported ${result.pack.icons.length} icon${result.pack.icons.length === 1 ? '' : 's'} from “${result.pack.name}”.`
			setPackStatus(statusText)
			toast.success(statusText)
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Could not import NIP-30 emoji pack.'
			setPackError(message)
		} finally {
			setImportingPack(false)
		}
	}

	return (
		<Tabs
			value={activeTab}
			onValueChange={(next) => setActiveTab(next as DisplayIconPickerTab)}
			className="gap-2"
		>
			<TabsList
				variant="line"
				aria-label="Icon source"
				className="grid h-7 w-full grid-cols-3 border-b border-border p-0"
			>
				<TabsTrigger
					value="icons"
					className="text-[11px] after:bottom-0 after:h-0 after:bg-transparent aria-selected:text-foreground aria-selected:after:border-b-2 aria-selected:after:border-primary aria-selected:after:opacity-100"
				>
					Icons
				</TabsTrigger>
				<TabsTrigger
					value="custom"
					className="text-[11px] after:bottom-0 after:h-0 after:bg-transparent aria-selected:text-foreground aria-selected:after:border-b-2 aria-selected:after:border-primary aria-selected:after:opacity-100"
				>
					Custom{customSymbols.length > 0 ? ` (${customSymbols.length})` : ''}
				</TabsTrigger>
				<TabsTrigger
					value="packs"
					className="text-[11px] after:bottom-0 after:h-0 after:bg-transparent aria-selected:text-foreground aria-selected:after:border-b-2 aria-selected:after:border-primary aria-selected:after:opacity-100"
				>
					Packs
				</TabsTrigger>
			</TabsList>

			{/* Tab 1: Bundled Lucide Icons (fast default) */}
			<TabsContent value="icons" className="space-y-2">
				<Input
					id={searchId}
					type="search"
					aria-label="Search icons"
					autoCorrect="off"
					autoCapitalize="none"
					spellCheck={false}
					className="h-7 text-xs"
					placeholder="Search icons..."
					value={query}
					onChange={(e) => setQuery(e.target.value)}
				/>
				<div className="grid max-h-48 grid-cols-6 gap-1 overflow-y-auto">
					{filteredNames.map((name) => {
						const iconId = lucideIconId(name)
						const isSelected = iconId === value
						return (
							<Button
								key={name}
								type="button"
								size="icon-xs"
								variant={isSelected ? 'default' : 'ghost'}
								className="h-8 w-8"
								title={name}
								aria-label={name}
								aria-pressed={isSelected}
								onClick={() => onSelect(iconId)}
							>
								<InlineIconSvg iconId={iconId} className="[&_svg]:h-4 [&_svg]:w-4" />
							</Button>
						)
					})}
					{filteredNames.length === 0 && (
						<span className="col-span-6 py-2 text-center text-[10px] text-muted-foreground">
							No icons match "{query}"
						</span>
					)}
				</div>
			</TabsContent>

			{/* Tab 2: Map-local Custom Symbols + Blossom Upload */}
			<TabsContent value="custom" className="space-y-2.5">
				<div className="space-y-1">
					<div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
						Map symbols
					</div>
					{customSymbols.length > 0 ? (
						<div className="grid max-h-32 grid-cols-4 gap-1 overflow-y-auto">
							{customSymbols.map((entry) => {
								const iconId = `${EMOJI_NAMESPACE}:${entry.shortcode}`
								const isSelected = iconId === value
								return (
									<button
										key={entry.shortcode}
										type="button"
										aria-pressed={isSelected}
										title={
											entry.alt ? `${entry.alt} (:${entry.shortcode}:)` : `:${entry.shortcode}:`
										}
										onClick={() => onSelect(iconId)}
										className={cn(
											'flex flex-col items-center justify-center gap-0.5 rounded-md border p-1.5 text-[10px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
											isSelected
												? 'border-primary bg-primary/15 text-foreground'
												: 'border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground',
										)}
									>
										<img src={entry.url} alt="" className="h-5 w-5 object-contain" loading="lazy" />
										<span className="w-full truncate text-center font-mono text-[9px]">
											:{entry.shortcode}:
										</span>
									</button>
								)
							})}
						</div>
					) : (
						<p className="rounded border border-dashed border-border px-2 py-2 text-[11px] text-muted-foreground">
							No custom symbols on this map yet. Upload an SVG/PNG below or import a NIP-30 pack.
						</p>
					)}
				</div>

				<form
					noValidate
					aria-labelledby={uploadHeadingId}
					onSubmit={handleUploadSubmit}
					className="space-y-2 border-t border-border pt-2"
				>
					<div id={uploadHeadingId} className="flex items-center gap-1 text-[11px] font-medium">
						<Upload className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
						<span>Upload SVG/PNG</span>
					</div>

					<div className="space-y-1">
						<label htmlFor={shortcodeId} className="block text-[10px] text-muted-foreground">
							Shortcode
						</label>
						<Input
							id={shortcodeId}
							name="shortcode"
							type="text"
							autoCorrect="off"
							autoCapitalize="none"
							spellCheck={false}
							className="h-7 text-xs font-mono"
							placeholder="e.g. radar_station"
							value={shortcodeInput}
							aria-invalid={Boolean(uploadError)}
							aria-describedby={shortcodeHintId}
							onChange={(e) => {
								setShortcodeInput(e.target.value)
								if (uploadError) setUploadError(null)
							}}
						/>
						<p id={shortcodeHintId} className="text-[10px] text-muted-foreground">
							Lowercase letters, digits, _ or - (published as NIP-30 emoji tag)
						</p>
					</div>

					<div className="space-y-1">
						<label htmlFor={fileInputId} className="block text-[10px] text-muted-foreground">
							SVG or PNG file
						</label>
						<Input
							ref={fileInputRef}
							id={fileInputId}
							name="symbolFile"
							type="file"
							accept=".svg,.png,image/svg+xml,image/png"
							className="h-7 cursor-pointer text-[11px] file:mr-2 file:text-[10px]"
							onChange={handleFileChange}
						/>
					</div>

					<div className="flex items-center justify-between gap-2">
						<label htmlFor={sdfSwitchId} className="text-[11px] text-foreground">
							Monochrome (tintable)
						</label>
						<Switch
							id={sdfSwitchId}
							size="sm"
							checked={monochromeSdf}
							onCheckedChange={setMonochromeSdf}
						/>
					</div>

					{uploadError && (
						<p role="alert" className="text-[11px] leading-snug text-destructive">
							{uploadError}
						</p>
					)}

					<Button
						type="submit"
						size="sm"
						className="h-7 w-full gap-1.5 text-xs"
						disabled={uploading}
					>
						{uploading ? (
							<>
								<Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
								Uploading…
							</>
						) : (
							<>
								<Upload className="h-3 w-3" aria-hidden="true" />
								Upload SVG/PNG
							</>
						)}
					</Button>
				</form>
			</TabsContent>

			{/* Tab 3: Built-in Starter Packs + NIP-30 kind-30030 Nostr Pack Importer */}
			<TabsContent value="packs" className="space-y-2.5">
				<div className="space-y-1.5">
					<div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
						Built-in starter packs
					</div>
					<div className="max-h-36 space-y-1.5 overflow-y-auto pr-0.5">
						{BUILTIN_SYMBOL_PACKS.map((pack) => {
							const pointIconPresets = pack.presets.filter(
								(preset) =>
									preset.geometryType === 'Point' &&
									typeof preset.style.displayIcon === 'string' &&
									isBundledDisplayIcon(preset.style.displayIcon),
							)
							return (
								<div
									key={pack.id}
									className="rounded-md border border-border bg-card/70 p-2 space-y-1"
								>
									<div className="flex items-center justify-between gap-2">
										<span className="text-xs font-medium text-foreground">{pack.name}</span>
										<span className="text-[10px] text-muted-foreground">
											{pack.presets.length} presets
										</span>
									</div>
									{pack.description && (
										<p className="text-[10px] leading-snug text-muted-foreground">
											{pack.description}
										</p>
									)}
									{pointIconPresets.length > 0 && (
										<div className="flex flex-wrap gap-1 pt-0.5">
											{pointIconPresets.map((preset) => {
												const iconId = preset.style.displayIcon as string
												const isSelected = iconId === value
												return (
													<Button
														key={preset.id}
														type="button"
														size="sm"
														variant={isSelected ? 'default' : 'outline'}
														className="h-6 gap-1 px-1.5 text-[10px]"
														onClick={() => onSelect(iconId)}
													>
														<InlineIconSvg iconId={iconId} className="[&_svg]:h-3 [&_svg]:w-3" />
														<span>{preset.name}</span>
													</Button>
												)
											})}
										</div>
									)}
								</div>
							)
						})}
					</div>
				</div>

				<form
					noValidate
					onSubmit={handleImportPackSubmit}
					className="space-y-1.5 border-t border-border pt-2"
				>
					<label
						htmlFor={naddrInputId}
						className="flex items-center gap-1 text-[11px] font-medium text-foreground"
					>
						<Package className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
						<span>Import Nostr pack (NIP-30 kind 30030)</span>
					</label>
					<div className="flex items-center gap-1">
						<Input
							id={naddrInputId}
							name="packNaddr"
							type="text"
							autoCorrect="off"
							autoCapitalize="none"
							spellCheck={false}
							className="h-7 flex-1 font-mono text-[11px]"
							placeholder="naddr1..."
							value={naddrInput}
							aria-invalid={Boolean(packError)}
							aria-describedby={naddrHintId}
							onChange={(e) => {
								setNaddrInput(e.target.value)
								if (packError) setPackError(null)
							}}
						/>
						<Button
							type="submit"
							size="sm"
							variant="outline"
							className="h-7 shrink-0 px-2 text-xs"
							disabled={importingPack}
						>
							{importingPack ? (
								<Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
							) : (
								'Import'
							)}
						</Button>
					</div>
					<p id={naddrHintId} className="text-[10px] text-muted-foreground">
						Paste a NIP-30 Emoji Set naddr to add its custom icons to this map.
					</p>

					{packError && (
						<p role="alert" className="text-[11px] leading-snug text-destructive">
							{packError}
						</p>
					)}

					{packStatus && (
						<div
							role="status"
							className="flex items-center justify-between gap-2 rounded bg-muted px-2 py-1 text-[10px] text-foreground"
						>
							<span>{packStatus}</span>
							<button
								type="button"
								className="shrink-0 font-medium underline"
								onClick={() => setActiveTab('custom')}
							>
								View
							</button>
						</div>
					)}

					{importedPacks.length > 0 && (
						<div className="space-y-1 pt-0.5">
							{importedPacks.map((pack) => (
								<div
									key={pack.id}
									className="flex items-center justify-between rounded border border-border/80 bg-muted/40 px-2 py-1 text-[10px]"
								>
									<span className="flex items-center gap-1 truncate font-medium">
										<Sparkles className="h-3 w-3 shrink-0 text-primary" aria-hidden="true" />
										<span className="truncate">{pack.name}</span>
									</span>
									<span className="shrink-0 text-muted-foreground">{pack.icons.length} icons</span>
								</div>
							))}
						</div>
					)}
				</form>
			</TabsContent>
		</Tabs>
	)
}

/**
 * "Icon" style row for Point features: a tabbed popover (`Icons · Custom · Packs`)
 * with fast bundled Lucide icons as the default, map-local NIP-30 / Blossom SVG+PNG
 * symbol upload on `Custom`, and built-in + NIP-30 kind-30030 pack import on `Packs`.
 */
export function DisplayIconPickerControl({
	value,
	onChange,
	defaultTab = 'icons',
	onSymbolsRegistered,
}: DisplayIconPickerControlProps) {
	const [open, setOpen] = useState(false)
	const collectionMeta = useEditorStore((state) => state.collectionMeta)
	const setCollectionMeta = useEditorStore((state) => state.setCollectionMeta)
	const activeDataset = useEditorStore((state) => state.activeDataset)

	const customSymbols = useMemo(() => {
		const eventSymbols = activeDataset?.event ? getDatasetEmojiSymbols(activeDataset.event) : []
		const metaSymbols = parseDatasetCustomSymbols(collectionMeta.customProperties)
		return mergeCustomSymbols(eventSymbols, metaSymbols)
	}, [activeDataset, collectionMeta.customProperties])

	useEffect(() => {
		if (customSymbols.length > 0) {
			registerCustomSymbols(customSymbols)
		}
	}, [customSymbols])

	const customSymbolMap = useMemo(
		() => new Map(customSymbols.map((entry) => [entry.shortcode, entry])),
		[customSymbols],
	)

	const handleRegisterSymbols = (entries: CustomSymbolEntry[]) => {
		const currentMeta = useEditorStore.getState().collectionMeta
		const { nextMeta, merged } = registerCustomSymbolsInCollectionMeta(currentMeta, entries)
		registerCustomSymbols(merged)
		setCollectionMeta(nextMeta)
		onSymbolsRegistered?.(merged)
	}

	const isBundled = isBundledDisplayIcon(value)
	const isEmoji = isEmojiDisplayIcon(value)
	const isBlossom = isBlossomDisplayIcon(value)

	const emojiShortcode = isEmoji && value ? value.slice(`${EMOJI_NAMESPACE}:`.length) : undefined
	const matchedEmojiEntry = emojiShortcode ? customSymbolMap.get(emojiShortcode) : undefined
	const blossomHash = isBlossom && value ? value.slice(`${BLOSSOM_NAMESPACE}:`.length) : undefined
	const bundledName = isBundled && value ? value.slice(value.indexOf(':') + 1) : undefined

	return (
		<div className="flex items-center gap-1">
			<span className="w-8 text-[10px] text-muted-foreground">Icon</span>
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger asChild>
					<Button
						type="button"
						size="sm"
						variant="outline"
						className="h-6 flex-1 justify-start gap-1.5 px-1.5 text-xs font-normal"
					>
						{isBundled && value ? (
							<>
								<InlineIconSvg iconId={value} className="[&_svg]:h-3.5 [&_svg]:w-3.5" />
								<span className="truncate">{bundledName}</span>
							</>
						) : isEmoji && emojiShortcode ? (
							<>
								{matchedEmojiEntry ? (
									<img
										src={matchedEmojiEntry.url}
										alt=""
										className="h-3.5 w-3.5 shrink-0 object-contain"
									/>
								) : (
									<ImageIcon
										className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
										aria-hidden="true"
									/>
								)}
								<span className="truncate font-mono text-[11px]">:{emojiShortcode}:</span>
							</>
						) : isBlossom && blossomHash ? (
							<>
								<img
									src={`${getBlossomServerUrl()}/${blossomHash}`}
									alt=""
									className="h-3.5 w-3.5 shrink-0 object-contain"
								/>
								<span className="truncate font-mono text-[11px]">
									blossom:{blossomHash.slice(0, 8)}…
								</span>
							</>
						) : (
							<span className="text-muted-foreground">{value ? `Unknown (${value})` : 'None'}</span>
						)}
					</Button>
				</PopoverTrigger>
				<PopoverContent aria-label="Choose point icon" className="w-72 p-2.5" align="start">
					<DisplayIconPickerPanel
						value={value}
						customSymbols={customSymbols}
						defaultTab={defaultTab}
						onRegisterSymbols={handleRegisterSymbols}
						onSelect={(iconId) => {
							onChange(iconId)
							setOpen(false)
						}}
					/>
				</PopoverContent>
			</Popover>
			{value !== undefined && (
				<Button
					type="button"
					size="icon-xs"
					variant="ghost"
					className="h-6 w-6 shrink-0"
					title="Remove icon"
					aria-label="Remove icon"
					onClick={() => onChange(undefined)}
				>
					<X className="h-3 w-3" />
				</Button>
			)}
		</div>
	)
}
