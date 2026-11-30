/** Escape plain text for safe interpolation into HTML text and double-quoted attributes. */
export function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#039;')
}

/**
 * Validate a URL for safe insertion into `<a href>` / `<img src>` attributes.
 * Accepts only `http:`, `https:`, or single-leading-slash site-relative paths.
 */
export function sanitizeSafeUrl(raw: string | undefined, fallback = ''): string {
	if (!raw) return fallback
	const value = raw.trim()
	if (value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')) {
		return value
	}
	try {
		const parsed = new URL(value)
		if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
			return parsed.href
		}
	} catch {
		// fall through to fallback
	}
	return fallback
}
