import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

const rootDir: string = resolve(import.meta.dirname, '..')
const distDir: string = resolve(rootDir, 'dist')
const tscBin: string = resolve(
  rootDir,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'tsc.cmd' : 'tsc',
)

// 1. 清理旧产物，避免已删除的源码残留到 dist/ 中
rmSync(distDir, { recursive: true, force: true })

// 2. 用构建配置把 src/ 编译到 dist/，并自动把相对导入从 .ts 改写成 .js
execFileSync(tscBin, ['-p', resolve(rootDir, 'tsconfig.build.json')], {
  cwd: rootDir,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})

// 3. 复制非 TS 运行时资产：Drizzle SQL 迁移目录（对应 src/paths.ts 的 getMigrationsDir）
cpSync(
  resolve(rootDir, 'src', 'drizzle', 'migrations'),
  resolve(distDir, 'drizzle', 'migrations'),
  { recursive: true },
)

// 4. 确保 CLI 入口具备可执行权限
chmodSync(resolve(distDir, 'main.js'), 0o755)
