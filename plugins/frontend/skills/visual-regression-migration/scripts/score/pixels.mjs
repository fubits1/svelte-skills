import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { digest } from '../shared/evidence.mjs'

const projectRequire = createRequire(resolve(process.env.VRT_PROJECT ?? '.', 'package.json'))
export const sharp = projectRequire(
	process.env.VRT_SHARP
		? resolve(process.env.VRT_SHARP)
		: projectRequire.resolve('sharp', {
				paths: [
					resolve(process.env.VRT_PROJECT ?? '.'),
					resolve(process.env.VRT_PROJECT ?? '.', 'node_modules/.pnpm')
				]
			})
)
sharp.concurrency(1)
sharp.cache(false)

export function decodeRgba(bytes) {
	return sharp(bytes)
		.toColourspace('srgb')
		.ensureAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true })
}

function blankContent({ info, data }, box, offscreenIsBlank = false) {
	if (!box) throw new Error('Missing content box')

	const { left, top, width, height } = box
	const right = left + width
	const bottom = top + height
	if (![left, top, right, bottom].every(Number.isFinite)) throw new Error('Invalid content box')

	const startX = Math.max(0, Math.ceil(left))
	const startY = Math.max(0, Math.ceil(top))
	const endX = Math.min(info.width, Math.floor(right))
	const endY = Math.min(info.height, Math.floor(bottom))
	if (startX >= endX || startY >= endY) {
		if (offscreenIsBlank) return true

		throw new Error('Empty content box')
	}
	// A colour covering 99.9% must win a majority vote. Verify its exact count.
	let colour
	let balance = 0
	for (let y = startY; y < endY; y++) {
		for (let x = startX; x < endX; x++) {
			const pixel = data.readUInt32BE((y * info.width + x) * 4)
			if (!balance) colour = pixel

			balance += pixel === colour ? 1 : -1
		}
	}
	if (!balance) return false

	let matches = 0
	for (let y = startY; y < endY; y++) {
		for (let x = startX; x < endX; x++) {
			if (data.readUInt32BE((y * info.width + x) * 4) === colour) matches++
		}
	}
	return matches * 1000 >= 999 * (endX - startX) * (endY - startY)
}

export async function isBlankPng(bytes) {
	const image = await decodeRgba(bytes)
	return blankContent(image, { left: 0, top: 0, ...image.info })
}

function viewportContentBox(record) {
	const { contentBox, shotGeometry } = record ?? {}
	const { main, viewport } = shotGeometry ?? {}
	if (!contentBox || !viewport?.window || !main?.clipSpace) return

	const origin =
		main.clipSpace === 'element' ? main.targetDocumentRect : (main.clip ?? { x: 0, y: 0 })
	const scroll = main.clipSpace === 'viewport' ? main.window : { scrollX: 0, scrollY: 0 }
	if (!origin || !scroll) return

	return {
		...contentBox,
		left: contentBox.left + origin.x + scroll.scrollX - viewport.window.scrollX,
		top: contentBox.top + origin.y + scroll.scrollY - viewport.window.scrollY
	}
}

export function isContentCropped({ left, top, width, height }, image) {
	return (
		left <= -1 || top <= -1 || left + width - image.width >= 1 || top + height - image.height >= 1
	)
}

function attachment(name, path, bytes, { width, height }) {
	return { name, path, hash: digest(bytes), width, height }
}

export async function compareImages(
	reference,
	actual,
	diff,
	referenceBytes = readFileSync(reference),
	actualBytes = readFileSync(actual),
	boxes,
	ignore = [],
	viewportRecords
) {
	const ignored = (x, y) =>
		ignore.some(
			(area) => x >= area.x && y >= area.y && x < area.x + area.width && y < area.y + area.height
		)
	const left = await decodeRgba(referenceBytes)
	const right = await decodeRgba(actualBytes)
	const width = Math.max(left.info.width, right.info.width)
	const height = Math.max(left.info.height, right.info.height)
	const overlap =
		Math.min(left.info.width, right.info.width) * Math.min(left.info.height, right.info.height)
	const total = left.info.width * left.info.height + right.info.width * right.info.height - overlap
	const overlay = Buffer.alloc(width * height * 4)
	let differing = 0
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const inLeft = y < left.info.height && x < left.info.width
			const inRight = y < right.info.height && x < right.info.width
			if (!inLeft && !inRight) continue

			const offset = 4 * (y * width + x)
			if (ignored(x, y)) {
				overlay.writeUInt32BE(0xc0c0c0ff, offset)
				continue
			}
			const leftOffset = 4 * (y * left.info.width + x)
			const rightOffset = 4 * (y * right.info.width + x)
			if (
				!inLeft ||
				!inRight ||
				left.data.readUInt32LE(leftOffset) !== right.data.readUInt32LE(rightOffset)
			) {
				differing++
				overlay.writeUInt32BE(0xff0000ff, offset)
				continue
			}

			const [red, green, blue, alpha] = left.data.subarray(leftOffset, leftOffset + 4)
			const luminance = 0.299 * red + 0.587 * green + 0.114 * blue
			const grey = Math.round(255 - (((255 - luminance) * alpha) / 255) * 0.25)
			overlay.fill(grey, offset, offset + 3)
			overlay[offset + 3] = 255
		}
	}

	await sharp(overlay, { raw: { width, height, channels: 4 } })
		.png()
		.toFile(diff)
	return {
		...(ignore.length && differing === 0
			? {
					ignoredPixelsDiffer:
						left.info.width !== right.info.width ||
						left.info.height !== right.info.height ||
						!left.data.equals(right.data)
				}
			: {}),
		blank: [left, right].some((image, index) => {
			if (blankContent(image, { left: 0, top: 0, ...image.info })) {
				const target = viewportContentBox(viewportRecords?.[index])
				return !target || blankContent(image, target, true)
			}
			return boxes && blankContent(image, boxes[index])
		}),
		cropped: boxes?.some((box, index) => isContentCropped(box, [left, right][index].info)),
		total,
		differing,
		percent: (100 * (total - differing)) / total,
		attachments: [
			attachment('reference', reference, referenceBytes, left.info),
			attachment('actual', actual, actualBytes, right.info),
			attachment('diff', diff, readFileSync(diff), { width, height })
		]
	}
}
