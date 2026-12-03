import * as vscode from 'vscode';
import { executeDedupe, planDedupe } from '../core/dedupe';
import { tildify } from '../core/paths';
import type { SkillsService } from './service';

/** Plans "remove duplicates", shows every change in a modal, applies it on confirmation. */
export async function removeDuplicates(service: SkillsService): Promise<boolean> {
  await service.refresh();
  const r = service.current;
  if (!r) return false;
  const home = r.context.homeDir;
  const t = (p: string) => tildify(p, home);
  const names = (ids: string[]) => ids.map((p) => service.providerName(p)).join(', ');

  const plan = await planDedupe(r.skills, r.locations, r.context.platform);
  const skippedLines = plan.skipped.map((s) => `  ${s.name}: ${s.wouldLose?.length ? `${names(s.wouldLose)} would lose it. ` : ''}${s.reason}\n    ${s.dirs.map(t).join('\n    ')}`);

  if (plan.actions.length === 0) {
    const msg = plan.skipped.length ? 'No duplicate can be removed safely.' : 'No duplicates found.';
    await vscode.window.showInformationMessage(msg, { modal: plan.skipped.length > 0, detail: plan.skipped.length ? ['Left as is:', ...skippedLines].join('\n') : undefined });
    return false;
  }

  const removes = plan.actions.filter((a) => a.kind === 'remove');
  const links = plan.actions.filter((a) => a.kind === 'link');
  const leavesRepo = removes.filter((a) => a.kind === 'remove' && a.leavesRepo);
  const detail = [
    ...(removes.length ? ['Remove (moved to the backup folder):', ...removes.map((a) => `  ${a.name}: ${t(a.skill.dir)}\n    kept: ${t(a.keep.dir)}`), ''] : []),
    ...(links.length
      ? ['Replace with a link to the kept copy (every agent keeps it, none sees it twice):', ...links.map((a) => `  ${a.name}: ${t(a.skill.dir)}\n    → ${t(a.keep.dir)}`), '']
      : []),
    ...(leavesRepo.length
      ? [`⚠ ${leavesRepo.length} project copy(ies) are removed in favour of your global one. If the project folder is committed, teammates lose them on their next pull.`, '']
      : []),
    ...(plan.skipped.length ? ['Left as is:', ...skippedLines, ''] : []),
    'Only byte-identical copies are touched (.DS_Store ignored). Everything removed can be restored from the backup folder.',
  ].join('\n');
  const action = `Fix ${plan.actions.length} duplicate(s)`;
  const choice = await vscode.window.showWarningMessage(`Remove duplicate skills?`, { modal: true, detail }, action);
  if (choice !== action) return false;

  const results = await executeDedupe(plan, { lock: service.lock, backupRoot: service.backupDir, platform: r.context.platform });
  await service.refresh();
  const failed = results.filter((x) => !x.ok);
  const done = results.length - failed.length;
  if (failed.length) {
    vscode.window.showWarningMessage(
      `Fixed ${done} duplicate(s); ${failed.length} left as is: ${failed.map((f) => `${f.action.name} (${t(f.action.skill.dir)}): ${f.error}`).join('; ')}`,
    );
  } else {
    const open = 'Open backup folder';
    void vscode.window.showInformationMessage(`Fixed ${done} duplicate(s).`, open).then((c) => {
      if (c === open) void vscode.commands.executeCommand('skillsManager.openBackups');
    });
  }
  return done > 0;
}
