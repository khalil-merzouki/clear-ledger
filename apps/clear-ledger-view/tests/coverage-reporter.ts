import { readdirSync } from 'node:fs'
import type {
  FullResult,
  Reporter,
  TestCase,
  TestResult,
} from '@playwright/test/reporter'
import { CoverageReport, type V8CoverageEntry } from 'monocart-coverage-reports'
import ts from 'typescript'

const isSource = (path: string) =>
  /(?:^|\/)src\/.+\.tsx?$/.test(path) &&
  !path.endsWith('/routeTree.gen.ts') &&
  !path.endsWith('.d.ts')

export default class CoverageReporter implements Reporter {
  private readonly entries: Buffer[] = []
  private missingCoverage = false

  onTestEnd(_test: TestCase, result: TestResult) {
    const entries = result.attachments.flatMap(({ name, body }) =>
      name === 'chromium-coverage' && body ? [body] : [],
    )
    if (result.status === 'passed' && !entries.length)
      this.missingCoverage = true
    this.entries.push(...entries)
  }

  async onEnd(result: FullResult) {
    try {
      if (this.missingCoverage || !this.entries.length)
        throw new Error('Chromium produced incomplete application coverage')
      const report = new CoverageReport({
        name: 'clear-ledger-view',
        outputDir: 'coverage',
        reports: ['v8', 'console-details', 'json-summary'],
        sourceFilter: isSource,
        outputFilter: ({ sourcePath }) =>
          sourcePath.startsWith('src/') && isSource(sourcePath),
        all: {
          dir: 'src',
          filter: isSource,
          transformer: async (entry) => {
            const compiled = ts.transpileModule(entry.source, {
              fileName: entry.url,
              compilerOptions: {
                target: ts.ScriptTarget.ES2022,
                jsx: ts.JsxEmit.ReactJSX,
                inlineSourceMap: true,
                inlineSources: true,
              },
            })
            entry.source = compiled.outputText
          },
        },
        v8Ignore: false,
        cleanCache: true,
      })
      for (const attachment of this.entries) {
        const entries: V8CoverageEntry[] = JSON.parse(attachment.toString())
        await report.add(entries)
      }
      const coverage = await report.generate()
      if (!coverage?.summary.lines.total || !coverage.summary.branches.total) {
        throw new Error(
          'The application line and branch coverage could not be calculated',
        )
      }
      const reported = new Set(
        coverage.files.map(({ sourcePath }) => sourcePath),
      )
      const missing = readdirSync('src', { recursive: true, encoding: 'utf8' })
        .map((path) => `src/${path.replaceAll('\\', '/')}`)
        .filter((path) => isSource(path) && !reported.has(path))
      if (missing.length)
        throw new Error(`Coverage omitted source files: ${missing.join(', ')}`)
      for (const [metric, minimum] of [
        ['lines', 80],
        ['branches', 70],
      ] as const) {
        const { covered, total } = coverage.summary[metric]
        if ((covered / total) * 100 < minimum) {
          throw new Error(
            `clear-ledger-view ${metric} coverage is below ${minimum}% (${covered}/${total})`,
          )
        }
      }
      return { status: result.status }
    } catch (error) {
      console.error(error)
      return { status: 'failed' as const }
    }
  }
}
