export function reviewPictures(pair) {
	const pictures = []
	for (const [phase, group] of [[pair.phase ?? 'final', pair], ['final', pair.final]]) {
		if (!group) continue

		pictures.push({ label: phase + ' main', image: group })
		for (const [role, image] of Object.entries(group.companions ?? {})) {
			pictures.push({ label: phase + ' ' + role, image })
		}
	}
	return pictures
}

export function additionalImages(pair) {
	return reviewPictures(pair).slice(1).map(({ image }) => image)
}

export function identicalAdditionalImages(pair) {
	return additionalImages(pair).every(image => image?.differing === 0)
}

export function reviewPassed(pair, category, allowThreshold = false) {
	if (pair.captureStatus === 'attachment verification failed' || category === 'attachment verification failed') return false
	if (pair.reason === 'Different or unknown target state' || pair.reason === 'Missing target state') return false
	if (category === 'accepted by owner') return true
	if (category === 'acceptance stale' || !identicalAdditionalImages(pair)) return false

	return (pair.scoredPassed ?? pair.passed) === true && (pair.differing === 0 || allowThreshold === true)
}

export function applyReviewResults(report, categories, allowThreshold = false) {
	report.categories = categories
	for (const pair of report.pairs) {
		pair.scoredPassed ??= pair.passed === true
		pair.passed = reviewPassed(pair, categories[pair.key], allowThreshold)
	}
	report.passed = report.pairs.filter(pair => pair.passed).length
}
