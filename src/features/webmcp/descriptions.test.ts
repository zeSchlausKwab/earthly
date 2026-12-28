import { expect, test } from 'bun:test'
import { browserDescription, browserSchema } from './descriptions'

test('browser schema guidance preserves validation and literal example data', () => {
	const literal = { description: 'get_editor_state', label: 'run_code' }
	const shared = {
		type: 'object',
		description: 'Read get_editor_state first.',
		properties: {
			camera: { anyOf: [{ type: 'string', description: 'Use set_map_view.' }] },
		},
		required: ['camera'],
		enum: ['get_editor_state'],
		default: literal,
		examples: [literal],
	}
	const native = browserSchema(shared)
	expect(native.description).toBe('Read earthly_get_map first.')
	expect(native.properties.camera.anyOf[0]?.description).toBe('Use earthly_set_map_view.')
	expect(native.enum).toEqual(shared.enum)
	expect(native.default).toEqual(shared.default)
	expect(native.examples).toEqual(shared.examples)
	expect(native.required).toEqual(shared.required)
	expect(shared.description).toBe('Read get_editor_state first.')
})

test('browserDescription rewrites Phase 1 cartographic markup tool names', () => {
	expect(
		browserDescription(
			'Use draw_curved_arrow, draw_range_rings, draw_dimension, or draw_spotlight for cartographic markup.',
		),
	).toBe(
		'Use earthly_draw_curved_arrow, earthly_draw_range_rings, earthly_draw_dimension, or earthly_draw_spotlight for cartographic markup.',
	)
})

test('browserDescription rewrites Phase 2 symbol pack and custom symbol tool names', () => {
	expect(
		browserDescription(
			'Call list_symbol_packs to browse presets and register_custom_symbol to add map-local NIP-30 icons.',
		),
	).toBe(
		'Call earthly_list_symbol_packs to browse presets and earthly_register_custom_symbol to add map-local NIP-30 icons.',
	)
})

test('browserDescription rewrites Time Map tool names', () => {
	expect(
		browserDescription(
			'Use read_time_map, write_time_map_draft, upsert_time_map_step, remove_time_map_step, and publish_time_map.',
		),
	).toBe(
		'Use earthly_read_time_map, earthly_write_time_map_draft, earthly_upsert_time_map_step, earthly_remove_time_map_step, and earthly_publish_time_map.',
	)
})
