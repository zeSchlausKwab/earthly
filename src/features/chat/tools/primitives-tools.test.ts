import Ajv from 'ajv'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { createHeadlessEditor } from '@/features/geo-editor/core/test-harness'
import { useEditorStore } from '@/features/geo-editor/store'
import {
	clearPendingDiffs,
	getAllPendingDiffs,
	resolvePendingDiff,
} from '@/features/chat/safeEditing/pendingDiffStore'
import { setSafetyLevelProvider } from '@/features/chat/safeEditing/safetyAccess'
import { isToolError } from './errors'
import { dispatch, registry } from './registry'

async function waitForPendingDiff() {
	for (let attempt = 0; attempt < 20; attempt += 1) {
		const pending = getAllPendingDiffs().filter((diff) => diff.status === 'pending')
		if (pending.length > 0) {
			expect(pending).toHaveLength(1)
			const [entry] = pending
			if (!entry) throw new Error('expected pending diff')
			return entry
		}
		await Promise.resolve()
	}
	throw new Error('timed out waiting for pending diff')
}

describe('draw_circle optional id and properties authoring ergonomics', () => {
	beforeEach(() => {
		useEditorStore.getState().setEditor(createHeadlessEditor())
		clearPendingDiffs()
		setSafetyLevelProvider(() => 3)
	})

	afterEach(() => {
		useEditorStore.getState().setEditor(null)
		clearPendingDiffs()
		setSafetyLevelProvider(() => 2)
	})

	it('exposes optional id and properties in the draw_circle JSON schema', () => {
		const schema = registry.get('draw_circle')?.schema.function.parameters
		expect(schema).toBeDefined()
		expect(schema?.required).toEqual(['center', 'radius', 'units'])
		expect(schema?.properties.id).toMatchObject({ type: 'string', minLength: 1 })
		expect(schema?.properties.properties).toMatchObject({
			type: 'object',
			additionalProperties: true,
		})

		const ajv = new Ajv({ strict: false, allowUnionTypes: true })
		const validate = ajv.compile(schema!)
		expect(
			validate({
				center: [13.4, 52.5],
				radius: 500,
				units: 'meters',
				id: 'zone-alpha',
				properties: { name: 'Alpha Zone', category: 'survey', fillColor: '#2563eb' },
			}),
		).toBe(true)
		expect(validate({ center: [13.4, 52.5], radius: 500, units: 'meters' })).toBe(true)
		expect(validate({ center: [13.4, 52.5], radius: 500, units: 'meters', id: '' })).toBe(false)
		expect(
			validate({ center: [13.4, 52.5], radius: 500, units: 'meters', properties: ['bad'] }),
		).toBe(false)
	})

	it('creates a circle with custom id and properties atomically in one call', async () => {
		const result = await dispatch('draw_circle', {
			center: [13.4, 52.5],
			radius: 2,
			units: 'kilometers',
			id: '  search-zone-1  ',
			properties: {
				name: 'Search Zone 1',
				category: 'search-zone',
				description: '2 km perimeter around harbor',
				fillColor: '#2563eb',
				fillOpacity: 0.15,
				priority: 1,
			},
		})

		expect(isToolError(result)).toBe(false)
		expect(result).toMatchObject({
			ok: true,
			featureId: 'search-zone-1',
			featureIds: ['search-zone-1'],
			cancelled: false,
		})

		const editor = useEditorStore.getState().editor
		expect(editor?.getAllFeatures()).toHaveLength(1)
		const created = editor?.getFeature('search-zone-1')
		expect(created?.id).toBe('search-zone-1')
		expect(created?.geometry.type).toBe('Polygon')
		expect(created?.properties).toMatchObject({
			featureId: 'search-zone-1',
			name: 'Search Zone 1',
			category: 'search-zone',
			description: '2 km perimeter around harbor',
			fillColor: '#2563eb',
			fillOpacity: 0.15,
			priority: 1,
		})
	})

	it('supports properties without id (auto-generated id)', async () => {
		const result = (await dispatch('draw_circle', {
			center: [13.4, 52.5],
			radius: 500,
			units: 'meters',
			properties: { name: 'Auto-ID Circle', tag: 'buffer' },
		})) as { ok: boolean; featureId: string }

		expect(isToolError(result)).toBe(false)
		expect(result.ok).toBe(true)
		expect(result.featureId.length).toBeGreaterThan(0)
		const created = useEditorStore.getState().editor?.getFeature(result.featureId)
		expect(created?.properties).toMatchObject({
			name: 'Auto-ID Circle',
			tag: 'buffer',
		})
	})

	it('rejects duplicate ids without overwriting the existing feature', async () => {
		const first = await dispatch('draw_circle', {
			center: [13.4, 52.5],
			radius: 300,
			units: 'meters',
			id: 'zone-unique',
			properties: { name: 'Original Zone' },
		})
		expect(isToolError(first)).toBe(false)

		const duplicate = await dispatch('draw_circle', {
			center: [14.0, 53.0],
			radius: 600,
			units: 'meters',
			id: 'zone-unique',
			properties: { name: 'Overwrite Attempt' },
		})
		expect(isToolError(duplicate)).toBe(true)
		if (!isToolError(duplicate)) throw new Error('expected ToolError')
		expect(duplicate.message).toContain('already exists')

		const editor = useEditorStore.getState().editor
		expect(editor?.getAllFeatures()).toHaveLength(1)
		expect(editor?.getFeature('zone-unique')?.properties?.name).toBe('Original Zone')
	})

	it('rejects empty/non-string id and non-object properties with zero mutation', async () => {
		for (const badArgs of [
			{ center: [13.4, 52.5], radius: 500, units: 'meters', id: '   ' },
			{ center: [13.4, 52.5], radius: 500, units: 'meters', id: 123 },
			{ center: [13.4, 52.5], radius: 500, units: 'meters', properties: null },
			{ center: [13.4, 52.5], radius: 500, units: 'meters', properties: ['bad'] },
			{ center: [13.4, 52.5], radius: 500, units: 'meters', properties: 'bad' },
		]) {
			const res = await dispatch('draw_circle', badArgs)
			expect(isToolError(res)).toBe(true)
		}
		expect(useEditorStore.getState().editor?.getAllFeatures()).toHaveLength(0)
	})

	it('rolls back cleanly when cancelled at Level 1', async () => {
		setSafetyLevelProvider(() => 1)
		const pending = dispatch('draw_circle', {
			center: [13.4, 52.5],
			radius: 500,
			units: 'meters',
			id: 'cancelled-zone',
			properties: { name: 'Should Roll Back' },
		})
		const entry = await waitForPendingDiff()
		expect(entry.diff.added).toHaveLength(1)
		resolvePendingDiff(entry.id, 'cancelled')
		const result = await pending
		expect(result).toEqual({ ok: true, cancelled: true })
		expect(useEditorStore.getState().editor?.getAllFeatures()).toHaveLength(0)
	})
})
