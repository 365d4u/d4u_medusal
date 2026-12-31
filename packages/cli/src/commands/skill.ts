import { cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { output } from '../runtime'

function destinations(target?: string) {
  if (target !== undefined) {
    if (!target.trim()) throw new Error('Provide --target <dir>')
    return [resolve(target)]
  }
  const dirs = [join(homedir(), '.codex/skills')]
  const agents = join(homedir(), '.agents/skills')
  if (statSync(agents, { throwIfNoEntry: false })?.isDirectory()) dirs.push(agents)
  return dirs
}

export const BUILTIN_SKILL_NAMES = [
  'd4u-banner',
  'd4u-catalog',
  'd4u-category',
  'd4u-daily',
  'd4u-feeds',
  'd4u-landing',
  'd4u-lp',
  'd4u-lp-block',
  'd4u-media',
  'd4u-pay',
  'd4u-pins',
  'd4u-reviews',
  'd4u-stories',
  'd4u-tracking',
] as const

export interface SyncedSkill { name: string; path: string }

function syncSkills(target?: string): SyncedSkill[] {
  const source = realpathSync(join(__dirname, '../skills'))
  const names = readdirSync(source, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith('d4u-'))
    .map(entry => entry.name).sort()

  return destinations(target).flatMap(dir => {
    mkdirSync(dir, { recursive: true })
    const sameDirectory = realpathSync(dir) === source
    return names.map(name => {
      const path = join(dir, name)
      if (!sameDirectory) {
        // Stage the whole skill first. Never follow links in an existing destination.
        const temp = mkdtempSync(join(dir, '.d4u-sync-'))
        try {
          cpSync(join(source, name), temp, { recursive: true })
          rmSync(path, { recursive: true, force: true })
          renameSync(temp, path)
        } finally {
          rmSync(temp, { recursive: true, force: true })
        }
      }
      return { name, path }
    })
  })
}

export function printSkills(skills: SyncedSkill[]) {
  for (const { name, path } of skills) console.log('已同步 ' + name + ' → ' + path)
}

export function skillList() {
  const source = realpathSync(join(__dirname, '../skills'))
  const skills: SyncedSkill[] = readdirSync(source, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith('d4u-'))
    .map(entry => ({ name: entry.name, path: join(source, entry.name) }))
    .sort((a, b) => a.name.localeCompare(b.name))
  output({ skills }, () => {
    for (const { name } of skills) console.log(name)
  })
}

export function skillSync(target?: string) {
  const skills = syncSkills(target)
  output({ skills }, () => printSkills(skills))
}
