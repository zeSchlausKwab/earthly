import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { ensureHtmlEntrypoint } from './ensure-html-entrypoint'

const temporaryDirectories: string[] = []

afterEach(async () => {
	await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })))
})

describe('HTML build entry point', () => {
	test('replaces a dependency chunk with the generated application entry point', async () => {
		await mkdir(resolve('.cache'), { recursive: true })
		const directory = await mkdtemp(join(resolve('.cache'), 'html-entry-'))
		temporaryDirectories.push(directory)
		const htmlPath = join(directory, 'index.html')
		const entryPath = join(directory, 'chunk-application.js')
		await writeFile(
			htmlPath,
			'<div id="root"></div><script type="module" crossorigin src="/chunk-polyfill.js"></script>',
		)
		await writeFile(entryPath, 'document.getElementById("root").textContent = "Earthly"')

		const result = await ensureHtmlEntrypoint([
			{ kind: 'entry-point', path: htmlPath },
			{ kind: 'chunk', path: join(directory, 'chunk-polyfill.js') },
			{ kind: 'entry-point', path: entryPath },
		])

		expect(result.corrected).toBe(true)
		expect(await Bun.file(htmlPath).text()).toContain('src="/chunk-application.js"')
	})

	test('emits modulepreload links for direct static chunk imports of the entry module', async () => {
		await mkdir(resolve('.cache'), { recursive: true })
		const directory = await mkdtemp(join(resolve('.cache'), 'html-preload-'))
		temporaryDirectories.push(directory)
		const htmlPath = join(directory, 'index.html')
		const entryPath = join(directory, 'chunk-entry.js')
		const depPath = join(directory, 'chunk-react.js')
		await writeFile(
			htmlPath,
			'<html><head><title>Earthly</title><script type="module" crossorigin src="/chunk-entry.js"></script></head><body><div id="root"></div></body></html>',
		)
		await writeFile(
			entryPath,
			'import{a}from"./chunk-react.js";import{b}from"/chunk-router.js";console.log(a,b);',
		)
		const depPath2 = join(directory, 'chunk-router.js')
		await writeFile(depPath, 'export const a = 1;')
		await writeFile(depPath2, 'export const b = 2;')

		const result = await ensureHtmlEntrypoint([
			{ kind: 'entry-point', path: htmlPath },
			{ kind: 'entry-point', path: entryPath },
			{ kind: 'chunk', path: depPath },
			{ kind: 'chunk', path: depPath2 },
		])

		expect(result.corrected).toBe(false)
		expect(result.preloadedChunks).toEqual(['/chunk-react.js', '/chunk-router.js'])
		const htmlOut = await Bun.file(htmlPath).text()
		expect(htmlOut).toContain('<link rel="modulepreload" crossorigin href="/chunk-react.js" />')
		expect(htmlOut).toContain('<link rel="modulepreload" crossorigin href="/chunk-router.js" />')
	})

	test('fails closed when build metadata contains ambiguous entry points', async () => {
		expect(
			ensureHtmlEntrypoint([
				{ kind: 'entry-point', path: '/tmp/index.html' },
				{ kind: 'entry-point', path: '/tmp/one.js' },
				{ kind: 'entry-point', path: '/tmp/two.js' },
			]),
		).rejects.toThrow('Expected one HTML and one JavaScript entry point')
	})
})
