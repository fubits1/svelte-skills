import { isDeepStrictEqual } from 'node:util'
import { verifiedCaptureInputs } from './evidence.mjs'

const assetRequest = /^GET (?:font|image|script|stylesheet) /

function isFailedGet(note) {
	return (
		/^GET /.test(note?.detail) &&
		(note.kind === 'failed-request' ||
			note.kind === 'failed-api-request' ||
			(note.kind === 'incomplete-request' && note.aborted === true))
	)
}

function isDroppableGet(note) {
	return (
		isFailedGet(note) || (note?.kind === 'incomplete-request' && assetRequest.test(note.detail))
	)
}

export function acceptablePairNotes(base, candidate, differing, masks = [], blank, evidence) {
	if (!Array.isArray(base) || !Array.isArray(candidate)) return false
	if (differing === 0 && !isDeepStrictEqual(base, candidate)) {
		if (
			!evidence ||
			!isDeepStrictEqual(
				base.filter((note) => !isDroppableGet(note)),
				candidate.filter((note) => !isDroppableGet(note))
			)
		)
			return false
	}
	if (differing === 0 && (base.length || candidate.length) && evidence) {
		const { records, companions } = evidence
		if (blank !== false || !companions?.viewport || records?.length !== 2) return false
		return (
			Object.values(companions).every(
				(image) => image?.blank === false && image.differing === 0 && !image.ignoredPixelsDiffer
			) &&
			records.every(
				(record) =>
					record.ok === true &&
					(record.lifecycle === undefined || record.lifecycle === 'success') &&
					record.setupHash === records[0].setupHash &&
					record.fixtureHash === records[0].fixtureHash &&
					verifiedCaptureInputs(record)
			)
		)
	}
	function split(notes) {
		const behaviour = []
		const remaining = []
		for (const note of notes) {
			const record = note?.recordedResponse
			if (
				note?.kind === 'failed-api-request' &&
				!note.aborted &&
				record &&
				/^[a-f0-9]{64}$/.test(record.key) &&
				Number.isSafeInteger(record.occurrence) &&
				record.occurrence > 0 &&
				Number.isInteger(note.status) &&
				note.status >= 400 &&
				note.status <= 599 &&
				note.status === record.status
			) {
				behaviour.push(JSON.stringify([note.detail, note.status, record.key, record.occurrence]))
			} else remaining.push(note)
		}
		return { behaviour: behaviour.sort(), remaining }
	}
	const sides = [split(base), split(candidate)]
	return (
		JSON.stringify(sides[0].behaviour) === JSON.stringify(sides[1].behaviour) &&
		sides.every((side) => acceptableNotes(side.remaining, differing, masks, blank))
	)
}

export function acceptableNotes(notes, differing, masks = [], blank) {
	if (!Array.isArray(notes)) return false
	return notes.every((note) => {
		if (differing !== 0) return false
		if (
			blank === false &&
			masks.includes(note?.frameMask) &&
			['incomplete-request', 'failed-request', 'failed-api-request'].includes(note?.kind) &&
			/^\S+ document \//.test(note.detail)
		)
			return true
		return note?.kind === 'incomplete-request' && assetRequest.test(note.detail)
	})
}
