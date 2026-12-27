import { useMemo } from 'react'
import { CommitGraph, type Branch, type Commit, type CommitNode } from '@dolthub/commit-graph'
import type { GitLogCommit } from '../../types'

interface GitCommitGraphViewProps {
  commits: GitLogCommit[]
  currentBranch: string | null
  onSelectCommit: (hash: string) => void
}

const BRANCH_COLORS = ['#bd5d3b', '#3d8a5a', '#4f7cac', '#a8731b', '#8d5b8c', '#4a9b9b']

export default function GitCommitGraphView({
  commits,
  currentBranch,
  onSelectCommit,
}: GitCommitGraphViewProps) {
  const { graphCommits, branchHeads } = useMemo(() => {
    const graphCommits: Commit[] = commits.map((c) => ({
      sha: c.hash,
      commit: {
        author: {
          name: c.author,
          email: c.email,
          date: c.date,
        },
        message: c.subject,
      },
      parents: c.parents.map((sha) => ({ sha })),
      onCommitNavigate: () => onSelectCommit(c.hash),
    }))

    const branchHeads: Branch[] = []
    for (const c of commits) {
      for (const rawRef of c.refs || []) {
        const cleaned = rawRef.replace(/^HEAD\s*->\s*/, '').replace(/^tag:\s*/, '').trim()
        if (!cleaned || cleaned === 'HEAD' || cleaned.endsWith('/HEAD')) continue
        branchHeads.push({ name: cleaned, commit: { sha: c.hash } })
      }
    }
    return { graphCommits, branchHeads }
  }, [commits, onSelectCommit])

  if (!graphCommits.length) {
    return <div className="git-empty">暂无提交历史</div>
  }

  return (
    <div className="commit-graph-wrap">
      <CommitGraph
        commits={graphCommits}
        branchHeads={branchHeads}
        currentBranch={currentBranch || undefined}
        graphStyle={{
          commitSpacing: 44,
          branchSpacing: 16,
          branchColors: BRANCH_COLORS,
          nodeRadius: 5,
        }}
        dateFormatFn={(d) => {
          const dt = new Date(d)
          return Number.isNaN(dt.getTime()) ? '' : dt.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
        }}
        onCommitClick={(node: CommitNode) => onSelectCommit(node.hash)}
      />
    </div>
  )
}
