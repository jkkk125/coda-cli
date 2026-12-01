import { useEffect, useState } from 'react'
import { Text, type TextProps } from 'ink'

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const INTERVAL_MS = 80

type SpinnerProps = {
  color?: TextProps['color']
  label?: string
}

export function Spinner({ color = 'cyan', label }: SpinnerProps) {
  const [frameIndex, setFrameIndex] = useState(0)

  useEffect(() => {
    const timer = setInterval(() => {
      setFrameIndex((i) => (i + 1) % FRAMES.length)
    }, INTERVAL_MS)
    return () => clearInterval(timer)
  }, [])

  return (
    <Text color={color}>
      {FRAMES[frameIndex]}
      {label ? ` ${label}` : ''}
    </Text>
  )
}
