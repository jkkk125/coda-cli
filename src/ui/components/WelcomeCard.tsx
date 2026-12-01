import { homedir } from 'node:os'
import { Box, Text } from 'ink'

function shortenHome(dir: string): string {
  const home = homedir()
  if (dir === home) return '~'
  if (dir.startsWith(`${home}/`) || dir.startsWith(`${home}\\`)) {
    return `~${dir.slice(home.length)}`
  }
  return dir
}

type WelcomeCardProps = {
  version: string
  modelLabel: string | null
  cwd: string
  columns: number
}

/**
 * 顶部欢迎卡片（宽终端两栏排布，窄终端自动单栏堆叠）。
 * 位于可滚动对话区最顶端，会随对话增长自然向上滚出视口。
 */
export function WelcomeCard({ version, modelLabel, cwd, columns }: WelcomeCardProps) {
  const isWide = columns >= 76
  const shortCwd = shortenHome(cwd)

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="cyan"
      paddingX={2}
      paddingY={0}
      marginBottom={1}
    >
      <Box marginBottom={1}>
        <Text color="cyanBright" bold>
          coda <Text dimColor>v{version}</Text>
        </Text>
      </Box>

      <Box flexDirection={isWide ? 'row' : 'column'} gap={isWide ? 3 : 1}>
        <Box
          flexDirection="column"
          alignItems={isWide ? 'center' : 'flex-start'}
          justifyContent="center"
          width={isWide ? 34 : undefined}
        >
          <Text bold>Welcome back!</Text>
          <Text color="cyanBright">
            {'  ╭─────╮\n  │ ▸ _ │\n  ╰──┬──╯'}
          </Text>
          <Box marginTop={1} flexDirection="column" alignItems={isWide ? 'center' : 'flex-start'}>
            <Text color={modelLabel ? 'blueBright' : 'yellowBright'}>
              {modelLabel ?? '尚未配置默认模型'}
            </Text>
            <Text dimColor>{shortCwd}</Text>
          </Box>
        </Box>

        <Box
          flexDirection="column"
          flexGrow={1}
          borderStyle={isWide ? 'single' : undefined}
          borderLeft={isWide}
          borderTop={false}
          borderRight={false}
          borderBottom={false}
          borderColor="gray"
          paddingLeft={isWide ? 2 : 0}
        >
          <Text color="cyanBright" bold>Quick Start</Text>
          <Text dimColor>
            {modelLabel
              ? '直接输入问题开始对话，或输入 / 查看全部斜杠命令'
              : '运行 /model add 交互式添加供应商与模型即可开始'}
          </Text>
          <Text dimColor>
            /model use 切模型 · /context 看上下文 · /compact 压缩 · /memory 长期记忆
          </Text>

          <Box marginTop={1} flexDirection="column">
            <Text color="cyanBright" bold>Shortcuts</Text>
            <Text dimColor>Enter 发送 · Shift+Enter / Ctrl+J 换行 · 粘贴自动保留多行</Text>
            <Text dimColor>PgUp / PgDn 或 Shift+↑↓ 翻阅历史 · Ctrl+C 清空或退出</Text>
          </Box>
        </Box>
      </Box>
    </Box>
  )
}
