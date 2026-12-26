import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const [checkout, stylesheet] = process.argv.slice(2)
if (!checkout || !stylesheet) {
	throw new Error('Usage: node references/stylesheet-queries.mjs <checkout> <stylesheet>')
}

const projectRequire = createRequire(resolve(checkout, 'package.json'))
const stylelintRequire = createRequire(projectRequire.resolve('stylelint'))
const postcss = stylelintRequire('postcss')
const file = realpathSync(resolve(checkout, stylesheet))
const root = postcss.parse(readFileSync(file, 'utf8'), { from: file })
const conditions = new Set()
root.walkAtRules(/^(?:media|container|import)$/i, (rule) => {
	conditions.add(`@${rule.name} ${rule.params}`)
})
process.stdout.write(JSON.stringify({ file, conditions: [...conditions] }, null, 2) + '\n')
