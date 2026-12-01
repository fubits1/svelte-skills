export function additionalImages(pair) {
	const images = Object.values(pair.companions ?? {})
	if (pair.final) images.push(pair.final, ...Object.values(pair.final.companions ?? {}))
	return images
}

export function identicalAdditionalImages(pair) {
	return additionalImages(pair).every(image => image?.differing === 0)
}

export function reviewPassed(pair, category, allowThreshold = false) {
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
