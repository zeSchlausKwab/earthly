import { describe, expect, test } from 'bun:test'
import { readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const PACKAGE_ROOT = fileURLToPath(new URL('.', import.meta.url))

const FORBIDDEN_IMPORT_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
	{ label: 'nostr', pattern: /nostr/i },
	{ label: 'applesauce', pattern: /applesauce/i },
	{ label: '@tanstack/react-router', pattern: /@tanstack\/react-router/i },
	{ label: '@/router', pattern: /(?:^|\/)@\/router(?:\/|$)|(?:^|\.\.\/)router(?:\/|$)/i },
	{ label: '@/features/chat', pattern: /features\/chat(?:\/|$)/i },
	{ label: '@/features/wallet', pattern: /features\/wallet(?:\/|$)/i },
	{ label: '@/features/auth', pattern: /features\/auth(?:\/|$)/i },
	{ label: '@/features/private-maps', pattern: /features\/private-maps(?:\/|$)/i },
	{ label: '@/features/field-sessions', pattern: /features\/field-sessions(?:\/|$)/i },
	{ label: '@/features/geo-editor/store', pattern: /features\/geo-editor\/store(?:\/|$)/i },
	{ label: 'blossom', pattern: /blossom/i },
]

const HEAVY_EAGER_IO_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
	{ label: 'shpjs', pattern: /^shpjs(?:\/|$)/i },
	{ label: '@mapbox/shp-write', pattern: /^@mapbox\/shp-write(?:\/|$)/i },
	{ label: 'jszip', pattern: /^jszip(?:\/|$)/i },
	{ label: 'papaparse', pattern: /^papaparse(?:\/|$)/i },
	{ label: '@/features/geo-editor/shapefile', pattern: /features\/geo-editor\/shapefile$/i },
	{ label: '@/features/geo-editor/csvImport', pattern: /features\/geo-editor\/csvImport$/i },
]

interface ExtractedImport {
	specifier: string
	kind: 'static' | 'dynamic' | 'require' | 'type'
}

async function collectPackageSourceFiles(dir: string): Promise<string[]> {
	const entries = await readdir(dir, { withFileTypes: true })
	const files: string[] = []
	for (const entry of entries) {
		const fullPath = join(dir, entry.name)
		if (entry.isDirectory()) {
			files.push(...(await collectPackageSourceFiles(fullPath)))
		} else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) {
			files.push(fullPath)
		}
	}
	return files.sort()
}

function extractModuleSpecifiers(filePath: string, sourceText: string): ExtractedImport[] {
	const scriptKind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
	const sourceFile = ts.createSourceFile(
		filePath,
		sourceText,
		ts.ScriptTarget.Latest,
		true,
		scriptKind,
	)
	const results: ExtractedImport[] = []

	function visit(node: ts.Node): void {
		if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
			results.push({
				specifier: node.moduleSpecifier.text,
				kind: node.importClause?.isTypeOnly ? 'type' : 'static',
			})
		} else if (
			ts.isExportDeclaration(node) &&
			node.moduleSpecifier &&
			ts.isStringLiteral(node.moduleSpecifier)
		) {
			results.push({
				specifier: node.moduleSpecifier.text,
				kind: node.isTypeOnly ? 'type' : 'static',
			})
		} else if (ts.isExternalModuleReference(node) && ts.isStringLiteral(node.expression)) {
			results.push({ specifier: node.expression.text, kind: 'require' })
		} else if (
			ts.isImportTypeNode(node) &&
			ts.isLiteralTypeNode(node.argument) &&
			ts.isStringLiteral(node.argument.literal)
		) {
			results.push({ specifier: node.argument.literal.text, kind: 'type' })
		} else if (ts.isCallExpression(node)) {
			const firstArg = node.arguments[0]
			if (
				node.expression.kind === ts.SyntaxKind.ImportKeyword &&
				firstArg &&
				ts.isStringLiteral(firstArg)
			) {
				results.push({ specifier: firstArg.text, kind: 'dynamic' })
			} else if (
				ts.isIdentifier(node.expression) &&
				node.expression.text === 'require' &&
				firstArg &&
				ts.isStringLiteral(firstArg)
			) {
				results.push({ specifier: firstArg.text, kind: 'require' })
			}
		}

		ts.forEachChild(node, visit)
	}

	visit(sourceFile)
	return results
}

describe('src/packages/map-editor pure library boundary', () => {
	test('every .ts/.tsx file under src/packages/map-editor/ has zero forbidden app/Nostr/router/store imports', async () => {
		const files = await collectPackageSourceFiles(PACKAGE_ROOT)
		const relativeFiles = files.map((file) => relative(PACKAGE_ROOT, file))

		expect(relativeFiles).toContain('index.ts')
		expect(relativeFiles).toContain('store.ts')
		expect(relativeFiles).toContain('MapCanvas.tsx')
		expect(relativeFiles).toContain('io.ts')

		const violations: string[] = []

		for (const filePath of files) {
			const relPath = relative(PACKAGE_ROOT, filePath)
			const source = await Bun.file(filePath).text()
			const imports = extractModuleSpecifiers(filePath, source)

			for (const entry of imports) {
				for (const forbidden of FORBIDDEN_IMPORT_PATTERNS) {
					if (forbidden.pattern.test(entry.specifier)) {
						violations.push(
							`${relPath}: ${entry.kind} import "${entry.specifier}" matches forbidden "${forbidden.label}"`,
						)
					}
				}
			}
		}

		expect(violations).toEqual([])
	})

	test('MapCanvas.tsx contains zero Nostr kind 34444 or Blossom dependencies', async () => {
		const source = await Bun.file(join(PACKAGE_ROOT, 'MapCanvas.tsx')).text()
		const imports = extractModuleSpecifiers(join(PACKAGE_ROOT, 'MapCanvas.tsx'), source)

		expect(imports.some((entry) => /blossom|34444|useNostr/i.test(entry.specifier))).toBe(false)
		expect(source).not.toContain('34444')
		expect(source).not.toMatch(/useNostrMapLayerAnnouncements|useBlossomOverlays/)
	})

	test('io.ts keeps heavy shapefile and CSV parsers strictly lazy (no static eager imports)', async () => {
		const ioPath = join(PACKAGE_ROOT, 'io.ts')
		const source = await Bun.file(ioPath).text()
		const imports = extractModuleSpecifiers(ioPath, source)

		const eagerHeavyViolations = imports
			.filter((entry) => entry.kind === 'static' || entry.kind === 'require')
			.filter((entry) => HEAVY_EAGER_IO_PATTERNS.some((rule) => rule.pattern.test(entry.specifier)))

		expect(eagerHeavyViolations).toEqual([])

		const dynamicSpecifiers = imports
			.filter((entry) => entry.kind === 'dynamic')
			.map((entry) => entry.specifier)
		expect(dynamicSpecifiers).toContain('@/features/geo-editor/shapefile')
		expect(dynamicSpecifiers).toContain('@/features/geo-editor/csvImport')
	})

	test('store.ts defines no process-wide singleton or browser storage coupling', async () => {
		const source = await Bun.file(join(PACKAGE_ROOT, 'store.ts')).text()
		expect(source).not.toContain('__earthlyEditorStore')
		expect(source).not.toContain('localStorage')
		expect(source).not.toContain('getCurrentPubkey')
	})
})
