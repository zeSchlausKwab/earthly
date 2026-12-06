import { describe, expect, test } from 'bun:test'
import { createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CanvasFrame, ShellFrame } from './ShellFrame'

describe('ShellFrame and CanvasFrame desktop chrome ergonomics', () => {
	test('collapses the desktop left margin with data-margin-collapsed and inert/aria-hidden', () => {
		const markup = renderToStaticMarkup(
			<ShellFrame
				topBar={<div>Top</div>}
				margin={<div>Margin content</div>}
				canvas={<div>Canvas</div>}
				threadOpen={false}
				threadDock="right"
				marginCollapsed={true}
				marginId="earthly-margin-panel"
			/>,
		)

		expect(markup).toContain('data-margin-collapsed="true"')
		expect(markup).toContain('id="earthly-margin-panel"')
		expect(markup).toContain('aria-hidden="true"')
		expect(markup).toContain('inert=""')
	})

	test('does not collapse the left column when Thread is open in the left dock', () => {
		const markup = renderToStaticMarkup(
			<ShellFrame
				topBar={<div>Top</div>}
				margin={<div>Margin content</div>}
				canvas={<div>Canvas</div>}
				thread={<div>Thread</div>}
				threadOpen={true}
				threadDock="left"
				marginCovered={true}
				marginCollapsed={true}
			/>,
		)

		expect(markup).not.toContain('data-margin-collapsed')
		expect(markup).toContain('data-thread-open="true"')
	})

	test('auto-hides ShelfStrip container and data-has-shelf when shelf is omitted', () => {
		const ref = createRef<HTMLDivElement>()
		const emptyMarkup = renderToStaticMarkup(
			<CanvasFrame containerRef={ref} status={<div>Status</div>} shelf={null}>
				<div>Map</div>
			</CanvasFrame>,
		)
		expect(emptyMarkup).not.toContain('data-has-shelf')
		expect(emptyMarkup).not.toContain('earthly-canvas-frame__shelf')
		expect(emptyMarkup).toContain('data-has-status="true"')

		const populatedMarkup = renderToStaticMarkup(
			<CanvasFrame containerRef={ref} status={<div>Status</div>} shelf={<div>Layer chip</div>}>
				<div>Map</div>
			</CanvasFrame>,
		)
		expect(populatedMarkup).toContain('data-has-shelf="true"')
		expect(populatedMarkup).toContain('earthly-canvas-frame__shelf')
		expect(populatedMarkup).toContain('Layer chip')
	})
})
