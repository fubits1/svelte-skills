if (import.meta.main && typeof window === 'undefined') {
	const { test } = await import('node:test')
	const { checkMatcher } = await import('./browser-checks.mjs')
	test('Chromium screenshot matcher detects a single changed pixel', checkMatcher)
} else {
	const { expect, inject, test } = await import('vitest')
	const { page } = await import('vitest/browser')

	test('compare the pilot image with its frozen reference', async () => {
		const image = new Image()
		image.src = inject('candidateImage')
		await image.decode()
		await page.viewport(image.naturalWidth, image.naturalHeight)
		document.body.style.margin = '0'
		image.style.display = 'block'
		document.body.replaceChildren(image)
		await expect(page.elementLocator(image)).toMatchScreenshot('pilot')
	})
}
