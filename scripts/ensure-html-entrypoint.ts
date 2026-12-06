import { basename } from 'node:path'

interface BuildOutput {
	kind: string
	path: string
}

export interface HtmlEntrypointResult {
	corrected: boolean
	htmlPath: string
	scriptPath: string
	preloadedChunks: string[]
}

/**
 * Extract direct static ESM chunk imports from a built entry file so the HTML
 * document can emit `<link rel="modulepreload">` hints and fetch the entry
 * dependency tree in parallel instead of discovering imports after parse.
 */
function extractStaticChunkPreloads(
	entrySource: string,
	knownJsBasenames: ReadonlySet<string>,
	publicPrefix: string,
): string[] {
	const found = new Set<string>()
	const importSpecPattern =
		/(?:(?:import|export)\s*(?:\*|\{[^}]*\}|[\w$,\s*]+)\s*from\s*|import\s*)["']((?:\.|\/)[^"']+\.js)["']/gu
	for (const match of entrySource.matchAll(importSpecPattern)) {
		const spec = match[1]
		if (!spec) continue
		const name = basename(spec)
		if (knownJsBasenames.has(name)) {
			found.add(`${publicPrefix}/${name}`)
		}
	}
	return Array.from(found)
}

/**
 * Bun 1.3 can emit an HTML module tag pointing at a dependency chunk instead
 * of the JavaScript artifact it identifies as the entry point. Repair that
 * association from Bun's own output metadata and fail closed on ambiguity.
 */
export async function ensureHtmlEntrypoint(
	outputs: readonly BuildOutput[],
	publicPath = '/',
): Promise<HtmlEntrypointResult> {
	const htmlOutputs = outputs.filter(
		(output) => output.kind === 'entry-point' && output.path.endsWith('.html'),
	)
	const scriptOutputs = outputs.filter(
		(output) => output.kind === 'entry-point' && output.path.endsWith('.js'),
	)
	if (htmlOutputs.length !== 1 || scriptOutputs.length !== 1) {
		throw new Error(
			`Expected one HTML and one JavaScript entry point, received ${htmlOutputs.length} HTML and ${scriptOutputs.length} JavaScript outputs`,
		)
	}

	const htmlOutput = htmlOutputs[0]
	const scriptOutput = scriptOutputs[0]
	if (!htmlOutput || !scriptOutput) throw new Error('Build entry-point metadata is incomplete')
	if (!(await Bun.file(scriptOutput.path).exists())) {
		throw new Error(`JavaScript entry point does not exist: ${scriptOutput.path}`)
	}

	const publicPrefix = publicPath.replace(/\/$/u, '')
	const entryBasename = basename(scriptOutput.path)
	const expectedScriptPath = `${publicPrefix}/${entryBasename}`
	let html = await Bun.file(htmlOutput.path).text()
	const moduleScriptPattern =
		/<script\b(?=[^>]*\btype=["']module["'])[^>]*\bsrc=["'][^"']+["'][^>]*><\/script>/iu
	const moduleScript = html.match(moduleScriptPattern)?.[0]
	if (!moduleScript) throw new Error(`No module entry script found in ${htmlOutput.path}`)

	const currentScriptPath = moduleScript.match(/\bsrc=["']([^"']+)["']/iu)?.[1]
	if (!currentScriptPath) throw new Error(`Module entry script has no src in ${htmlOutput.path}`)
	const corrected = currentScriptPath !== expectedScriptPath
	let changed = false
	if (corrected) {
		const correctedScript = moduleScript.replace(
			/\bsrc=["'][^"']+["']/iu,
			`src="${expectedScriptPath}"`,
		)
		html = html.replace(moduleScript, correctedScript)
		changed = true
	}

	const knownJsBasenames = new Set(
		outputs
			.filter((output) => output.path.endsWith('.js'))
			.map((output) => basename(output.path))
			.filter((name) => name !== entryBasename),
	)
	const entrySource = await Bun.file(scriptOutput.path).text()
	const preloadedChunks = extractStaticChunkPreloads(entrySource, knownJsBasenames, publicPrefix)
	if (preloadedChunks.length > 0 && /<\/head>/iu.test(html)) {
		const preloadTags = preloadedChunks
			.filter((href) => !html.includes(`href="${href}"`))
			.map((href) => `<link rel="modulepreload" crossorigin href="${href}" />`)
		if (preloadTags.length > 0) {
			html = html.replace(/<\/head>/iu, `${preloadTags.join('')}</head>`)
			changed = true
		}
	}

	if (changed) {
		await Bun.write(htmlOutput.path, html)
	}

	const verifiedHtml = await Bun.file(htmlOutput.path).text()
	if (!verifiedHtml.includes(`src="${expectedScriptPath}"`)) {
		throw new Error(`HTML does not reference JavaScript entry point ${expectedScriptPath}`)
	}
	return {
		corrected,
		htmlPath: htmlOutput.path,
		scriptPath: expectedScriptPath,
		preloadedChunks,
	}
}
