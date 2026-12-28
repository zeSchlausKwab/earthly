import {
	point,
	distance,
	bearing,
	transformScale,
	transformTranslate,
	union,
	difference,
	buffer,
	simplify,
	featureCollection,
} from '@turf/turf'
import type { Feature, MultiPolygon, Polygon, Position } from 'geojson'
import type { Map } from 'maplibre-gl'
import { simplifyLineWasm, type Position2D } from '@/lib/wasm/earthlyWasm'
import type { EditorFeature, IManager, TransformOptions } from '../types'
import { rotateGeometry, splitLineAtPoint } from '../utils/geometry'

export class TransformManager implements IManager {
	private map?: Map

	onAdd(map: Map): void {
		this.map = map
	}

	onRemove(): void {
		this.map = undefined
	}

	rotate(feature: EditorFeature, options: TransformOptions): EditorFeature {
		if (!options.angle) return feature

		const rotated = rotateGeometry(feature, options.center, options.angle)

		return {
			...feature,
			geometry: rotated.geometry,
		}
	}

	rotateMultiple(features: EditorFeature[], options: TransformOptions): EditorFeature[] {
		return features.map((feature) => this.rotate(feature, options))
	}

	scale(feature: EditorFeature, options: TransformOptions): EditorFeature {
		if (!options.scale || options.scale === 1) return feature

		const scaled = transformScale(feature, options.scale, {
			origin: options.center,
		})

		return {
			...feature,
			geometry: scaled.geometry,
		}
	}

	scaleMultiple(features: EditorFeature[], options: TransformOptions): EditorFeature[] {
		return features.map((feature) => this.scale(feature, options))
	}

	translate(feature: EditorFeature, distance: number, direction: number): EditorFeature {
		const translated = transformTranslate(feature, distance, direction, {
			units: 'meters',
		})

		return {
			...feature,
			geometry: translated.geometry,
		}
	}

	move(feature: EditorFeature, fromPoint: Position, toPoint: Position): EditorFeature {
		const from = point(fromPoint)
		const to = point(toPoint)
		const dist = distance(from, to, { units: 'meters' })
		const dir = bearing(from, to)

		return this.translate(feature, dist, dir)
	}

	splitLine(feature: EditorFeature, splitPoint: Position): [EditorFeature, EditorFeature] | null {
		if (feature.geometry.type !== 'LineString') {
			return null
		}

		const coords = feature.geometry.coordinates as Position[]
		const [firstHalf, secondHalf] = splitLineAtPoint(coords, splitPoint)

		const feature1: EditorFeature = {
			...feature,
			id: `${feature.id}_split_1`,
			geometry: {
				type: 'LineString',
				coordinates: firstHalf,
			},
		}

		const feature2: EditorFeature = {
			...feature,
			id: `${feature.id}_split_2`,
			geometry: {
				type: 'LineString',
				coordinates: secondHalf,
			},
		}

		return [feature1, feature2]
	}

	union(features: EditorFeature[]): EditorFeature | null {
		const first = features[0]
		if (!first || features.length < 2) return null
		if (first.geometry.type !== 'Polygon' && first.geometry.type !== 'MultiPolygon') return null

		try {
			let result: EditorFeature = first
			let currentPoly: Feature<Polygon | MultiPolygon> = {
				type: 'Feature',
				geometry: first.geometry,
				properties: first.properties ?? {},
			}

			for (let i = 1; i < features.length; i++) {
				const next = features[i]
				if (!next || (next.geometry.type !== 'Polygon' && next.geometry.type !== 'MultiPolygon')) {
					continue
				}
				const nextPoly: Feature<Polygon | MultiPolygon> = {
					type: 'Feature',
					geometry: next.geometry,
					properties: next.properties ?? {},
				}
				const unioned = union(featureCollection([currentPoly, nextPoly]))
				if (unioned) {
					currentPoly = unioned
					result = {
						...result,
						geometry: unioned.geometry,
					}
				}
			}

			return result
		} catch (error) {
			console.error('Union failed:', error)
			return null
		}
	}

	difference(feature1: EditorFeature, feature2: EditorFeature): EditorFeature | null {
		if (
			(feature1.geometry.type !== 'Polygon' && feature1.geometry.type !== 'MultiPolygon') ||
			(feature2.geometry.type !== 'Polygon' && feature2.geometry.type !== 'MultiPolygon')
		) {
			return null
		}
		try {
			const poly1: Feature<Polygon | MultiPolygon> = {
				type: 'Feature',
				geometry: feature1.geometry,
				properties: feature1.properties ?? {},
			}
			const poly2: Feature<Polygon | MultiPolygon> = {
				type: 'Feature',
				geometry: feature2.geometry,
				properties: feature2.properties ?? {},
			}
			const diff = difference(featureCollection([poly1, poly2]))
			if (!diff) return null

			return {
				...feature1,
				geometry: diff.geometry,
			}
		} catch (error) {
			console.error('Difference failed:', error)
			return null
		}
	}

	buffer(
		feature: EditorFeature,
		radius: number,
		units: 'meters' | 'kilometers' = 'meters',
	): EditorFeature {
		const buffered = buffer(feature, radius, { units })

		return {
			...feature,
			geometry: buffered!.geometry,
		}
	}

	simplify(feature: EditorFeature, tolerance: number = 0.01): EditorFeature {
		if (
			feature.geometry.type === 'LineString' &&
			feature.geometry.coordinates.every(
				(c) => c.length === 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]),
			)
		) {
			const simplifiedCoords = simplifyLineWasm(
				feature.geometry.coordinates as Position2D[],
				Math.max(0, tolerance) * 111_320,
			)
			if (simplifiedCoords && simplifiedCoords.length >= 2) {
				return {
					...feature,
					geometry: {
						type: 'LineString',
						coordinates: simplifiedCoords,
					},
				}
			}
		}

		const simplified = simplify(feature, { tolerance, highQuality: true })

		return {
			...feature,
			geometry: simplified.geometry,
		}
	}
}
