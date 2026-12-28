import { Plus, Trash2 } from 'lucide-react'
import { useMemo } from 'react'
import { useEditorStore } from '@/features/geo-editor/store'
import { eventStore } from '@/lib/nostr'
import { GeoRichTextEditor, type GeoFeatureItem } from '../editor/DeferredGeoRichTextEditor'
import {
	EntityTaxonomyPicker,
	MAP_TAXONOMY_CUSTOM_PROP,
	collectStoreCatalogHashtags,
	readMapDraftTaxonomy,
	writeMapDraftTaxonomy,
	type TaxonomySelection,
} from '../taxonomy'
import { Button } from '../ui/button'
import { Input } from '../ui/input'

/**
 * Compact section for editing dataset/collection metadata and taxonomy.
 */
interface DatasetMetadataSectionProps {
	availableFeatures?: GeoFeatureItem[]
}

export function DatasetMetadataSection({
	availableFeatures = [],
}: DatasetMetadataSectionProps = {}) {
	const collectionMeta = useEditorStore((state) => state.collectionMeta)
	const setCollectionMeta = useEditorStore((state) => state.setCollectionMeta)
	const activeDataset = useEditorStore((state) => state.activeDataset)
	const newCollectionProp = useEditorStore((state) => state.newCollectionProp)
	const setNewCollectionProp = useEditorStore((state) => state.setNewCollectionProp)

	const taxonomy = useMemo(
		() => readMapDraftTaxonomy(collectionMeta, activeDataset),
		[collectionMeta, activeDataset],
	)
	const suggestedHashtags = useMemo(() => collectStoreCatalogHashtags(eventStore), [])
	const visibleCustomProperties = useMemo(
		() =>
			Object.entries(collectionMeta.customProperties).filter(
				([key]) => key !== MAP_TAXONOMY_CUSTOM_PROP,
			),
		[collectionMeta.customProperties],
	)

	const onNameChange = (value: string) => {
		setCollectionMeta({ ...collectionMeta, name: value })
	}

	const onDescriptionChange = (value: string) => {
		setCollectionMeta({ ...collectionMeta, description: value })
	}

	const onColorChange = (value: string) => {
		setCollectionMeta({ ...collectionMeta, color: value })
	}

	const onTaxonomyChange = (next: TaxonomySelection) => {
		setCollectionMeta(writeMapDraftTaxonomy(collectionMeta, next))
	}

	const onCustomPropertyChange = (key: string, value: string) => {
		setCollectionMeta({
			...collectionMeta,
			customProperties: { ...collectionMeta.customProperties, [key]: value },
		})
	}

	const onCustomPropertyRemove = (key: string) => {
		const next = { ...collectionMeta.customProperties }
		delete next[key]
		setCollectionMeta({ ...collectionMeta, customProperties: next })
	}

	const onAddCustomProperty = () => {
		if (!newCollectionProp.key || newCollectionProp.key === MAP_TAXONOMY_CUSTOM_PROP) return
		setCollectionMeta({
			...collectionMeta,
			customProperties: {
				...collectionMeta.customProperties,
				[newCollectionProp.key]: newCollectionProp.value,
			},
		})
		setNewCollectionProp({ key: '', value: '' })
	}

	const handleKeyDown = (e: React.KeyboardEvent) => {
		if (e.key === 'Enter' && newCollectionProp.key) {
			if (e.nativeEvent.isComposing || e.keyCode === 229) return
			e.preventDefault()
			onAddCustomProperty()
		}
	}

	return (
		<div className="space-y-3">
			{/* Name + Color inline */}
			<div className="flex items-center gap-2">
				<Input
					className="h-7 text-xs flex-1"
					placeholder="Name"
					aria-label="Map name"
					value={collectionMeta.name}
					onChange={(e) => onNameChange(e.target.value)}
				/>
				<Input
					type="color"
					aria-label="Map accent color"
					className="h-7 w-10 p-0.5 rounded border border-border"
					value={collectionMeta.color}
					onChange={(e) => onColorChange(e.target.value)}
				/>
			</div>

			<GeoRichTextEditor
				initialValue={collectionMeta.description}
				placeholder="Description (optional)"
				availableFeatures={availableFeatures}
				onChange={onDescriptionChange}
				rows={3}
				className="min-h-[110px]"
			/>

			<EntityTaxonomyPicker
				value={taxonomy}
				onChange={onTaxonomyChange}
				suggestedHashtags={suggestedHashtags}
				existingCategories={activeDataset?.labels}
				compact
				idPrefix="map-taxonomy"
			/>

			{/* Custom properties - compact */}
			<div className="space-y-1">
				<div className="text-[10px] text-muted-foreground uppercase tracking-wide">Properties</div>
				{visibleCustomProperties.map(([key, value]) => (
					<div key={key} className="flex items-center gap-1">
						<span className="text-[10px] text-muted-foreground min-w-[40px] truncate">{key}</span>
						<Input
							className="h-6 text-xs flex-1"
							value={String(value)}
							onChange={(e) => onCustomPropertyChange(key, e.target.value)}
						/>
						<Button
							type="button"
							size="icon-xs"
							variant="ghost"
							className="text-destructive"
							aria-label={`Remove property ${key}`}
							onClick={() => onCustomPropertyRemove(key)}
						>
							<Trash2 className="h-3 w-3" />
						</Button>
					</div>
				))}

				{/* Add new */}
				<div className="flex items-center gap-1">
					<Input
						className="h-6 text-xs flex-1"
						placeholder="key"
						aria-label="Property key"
						value={newCollectionProp.key}
						onChange={(e) => setNewCollectionProp({ ...newCollectionProp, key: e.target.value })}
						onKeyDown={handleKeyDown}
					/>
					<Input
						className="h-6 text-xs flex-1"
						placeholder="value"
						aria-label="Property value"
						value={newCollectionProp.value}
						onChange={(e) => setNewCollectionProp({ ...newCollectionProp, value: e.target.value })}
						onKeyDown={handleKeyDown}
					/>
					<Button
						type="button"
						size="icon-xs"
						variant="outline"
						aria-label="Add property"
						onClick={onAddCustomProperty}
						disabled={!newCollectionProp.key}
					>
						<Plus className="h-3 w-3" />
					</Button>
				</div>
			</div>
		</div>
	)
}
