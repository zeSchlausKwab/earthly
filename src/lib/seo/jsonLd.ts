import { nip19 } from 'nostr-tools'
import type { EarthlyBrowseKind } from '../../router/routeContract'

export interface JsonLdListItem {
	name: string
	url: string
	description?: string
}

export function buildBreadcrumbJsonLd(
	items: Array<{ name: string; url: string }>,
): Record<string, unknown> {
	return {
		'@context': 'https://schema.org',
		'@type': 'BreadcrumbList',
		itemListElement: items.map((item, index) => ({
			'@type': 'ListItem',
			position: index + 1,
			name: item.name,
			item: item.url,
		})),
	}
}

export function buildHomeJsonLd(baseUrl: string): Array<Record<string, unknown>> {
	return [
		{
			'@context': 'https://schema.org',
			'@type': 'WebSite',
			name: 'Earthly',
			url: `${baseUrl}/`,
			description:
				'Collaborative geographic mapping on Nostr. Create GeoJSON maps, read illustrated map stories, and explore shared places on an open network.',
		},
		{
			'@context': 'https://schema.org',
			'@type': 'WebApplication',
			name: 'Earthly',
			url: `${baseUrl}/`,
			applicationCategory: 'MapsApplication',
			operatingSystem: 'Web Browser, Android, macOS, Linux',
			isAccessibleForFree: true,
			offers: {
				'@type': 'Offer',
				price: '0',
				priceCurrency: 'USD',
			},
			sameAs: ['https://github.com/zeSchlausKwab/earthly'],
			description:
				'Open-source collaborative GeoJSON map editor, illustrated map stories, and decentralized atlases powered by Nostr.',
		},
	]
}

export function buildTourJsonLd(baseUrl: string): Array<Record<string, unknown>> {
	return [
		{
			'@context': 'https://schema.org',
			'@type': 'WebPage',
			name: 'Tour Earthly — Maps become shared places',
			url: `${baseUrl}/tour`,
			description:
				'See how Earthly turns local knowledge into collaborative GeoJSON maps on Nostr—from drawing a place to commenting and sharing on mobile.',
		},
		buildBreadcrumbJsonLd([
			{ name: 'Earthly', url: `${baseUrl}/` },
			{ name: 'Tour', url: `${baseUrl}/tour` },
		]),
	]
}

export function buildBrowseJsonLd(
	baseUrl: string,
	browseKind: EarthlyBrowseKind,
	title: string,
	description: string,
	items: JsonLdListItem[],
): Array<Record<string, unknown>> {
	const pageUrl = `${baseUrl}/browse/${browseKind}`
	return [
		{
			'@context': 'https://schema.org',
			'@type': 'CollectionPage',
			name: title,
			url: pageUrl,
			description,
			mainEntity: {
				'@type': 'ItemList',
				numberOfItems: items.length,
				itemListElement: items.slice(0, 50).map((item, index) => ({
					'@type': 'ListItem',
					position: index + 1,
					name: item.name,
					url: item.url,
					...(item.description ? { description: item.description } : {}),
				})),
			},
		},
		buildBreadcrumbJsonLd([
			{ name: 'Earthly', url: `${baseUrl}/` },
			{ name: title, url: pageUrl },
		]),
	]
}

export function buildStoryJsonLd(params: {
	baseUrl: string
	canonicalUrl: string
	title: string
	description: string
	imageUrl: string
	createdAt: number
	publishedAt?: number
	authorPubkey?: string
	authorName?: string
	tags?: string[]
}): Array<Record<string, unknown>> {
	const publishedIso = new Date((params.publishedAt ?? params.createdAt) * 1000).toISOString()
	const modifiedIso = new Date(params.createdAt * 1000).toISOString()
	const authorUrl = params.authorPubkey
		? `${params.baseUrl}/person/${nip19.npubEncode(params.authorPubkey)}`
		: undefined

	return [
		{
			'@context': 'https://schema.org',
			'@type': 'Article',
			headline: params.title,
			description: params.description,
			url: params.canonicalUrl,
			mainEntityOfPage: {
				'@type': 'WebPage',
				'@id': params.canonicalUrl,
			},
			image: [params.imageUrl],
			datePublished: publishedIso,
			dateModified: modifiedIso,
			...(params.authorName || authorUrl
				? {
						author: {
							'@type': 'Person',
							name: params.authorName || 'Earthly Contributor',
							...(authorUrl ? { url: authorUrl } : {}),
						},
					}
				: {}),
			publisher: {
				'@type': 'Organization',
				name: 'Earthly',
				url: `${params.baseUrl}/`,
			},
			...(params.tags?.length ? { keywords: params.tags.join(', ') } : {}),
		},
		buildBreadcrumbJsonLd([
			{ name: 'Earthly', url: `${params.baseUrl}/` },
			{ name: 'Stories', url: `${params.baseUrl}/browse/stories` },
			{ name: params.title, url: params.canonicalUrl },
		]),
	]
}

export function buildMapJsonLd(params: {
	baseUrl: string
	canonicalUrl: string
	title: string
	description: string
	imageUrl: string
	createdAt: number
	authorPubkey?: string
	authorName?: string
	bbox?: [number, number, number, number]
	tags?: string[]
}): Array<Record<string, unknown>> {
	const modifiedIso = new Date(params.createdAt * 1000).toISOString()
	const authorUrl = params.authorPubkey
		? `${params.baseUrl}/person/${nip19.npubEncode(params.authorPubkey)}`
		: undefined

	// Schema.org GeoShape.box format: "minLat minLon maxLat maxLon"
	const spatialCoverage = params.bbox
		? {
				'@type': 'Place',
				geo: {
					'@type': 'GeoShape',
					box: `${params.bbox[1]} ${params.bbox[0]} ${params.bbox[3]} ${params.bbox[2]}`,
				},
			}
		: undefined

	return [
		{
			'@context': 'https://schema.org',
			'@type': 'Dataset',
			name: params.title,
			description: params.description,
			url: params.canonicalUrl,
			image: params.imageUrl,
			dateModified: modifiedIso,
			isAccessibleForFree: true,
			encodingFormat: 'application/geo+json',
			...(params.authorName || authorUrl
				? {
						creator: {
							'@type': 'Person',
							name: params.authorName || 'Earthly Contributor',
							...(authorUrl ? { url: authorUrl } : {}),
						},
					}
				: {}),
			...(spatialCoverage ? { spatialCoverage } : {}),
			...(params.tags?.length ? { keywords: params.tags } : {}),
		},
		buildBreadcrumbJsonLd([
			{ name: 'Earthly', url: `${params.baseUrl}/` },
			{ name: 'Maps', url: `${params.baseUrl}/browse/maps` },
			{ name: params.title, url: params.canonicalUrl },
		]),
	]
}

export function buildAtlasJsonLd(params: {
	baseUrl: string
	canonicalUrl: string
	title: string
	description: string
	imageUrl: string
	items: JsonLdListItem[]
}): Array<Record<string, unknown>> {
	return [
		{
			'@context': 'https://schema.org',
			'@type': 'CollectionPage',
			name: params.title,
			description: params.description,
			url: params.canonicalUrl,
			image: params.imageUrl,
			...(params.items.length > 0
				? {
						mainEntity: {
							'@type': 'ItemList',
							numberOfItems: params.items.length,
							itemListElement: params.items.slice(0, 50).map((item, index) => ({
								'@type': 'ListItem',
								position: index + 1,
								name: item.name,
								url: item.url,
							})),
						},
					}
				: {}),
		},
		buildBreadcrumbJsonLd([
			{ name: 'Earthly', url: `${params.baseUrl}/` },
			{ name: 'Atlases', url: `${params.baseUrl}/browse/atlases` },
			{ name: params.title, url: params.canonicalUrl },
		]),
	]
}

export function buildPersonJsonLd(params: {
	baseUrl: string
	canonicalUrl: string
	name: string
	about?: string
	picture?: string
	website?: string
}): Array<Record<string, unknown>> {
	return [
		{
			'@context': 'https://schema.org',
			'@type': 'ProfilePage',
			url: params.canonicalUrl,
			mainEntity: {
				'@type': 'Person',
				name: params.name,
				url: params.canonicalUrl,
				...(params.about ? { description: params.about } : {}),
				...(params.picture ? { image: params.picture } : {}),
				...(params.website ? { sameAs: [params.website] } : {}),
			},
		},
		buildBreadcrumbJsonLd([
			{ name: 'Earthly', url: `${params.baseUrl}/` },
			{ name: 'People', url: `${params.baseUrl}/browse/people` },
			{ name: params.name, url: params.canonicalUrl },
		]),
	]
}
