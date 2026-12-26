/**
 * Pi side of the hard-rule guard. The rules live in scripts/guard-hard-rules.mjs.
 *
 * Pi loads this file only in a folder you trust. Plain JavaScript syntax on purpose, so the unit
 * test can import it on every Node version the repository supports.
 */
import { evaluateCommand } from '../../scripts/guard-hard-rules.mjs';

const SHELL_TOOLS = ['bash', 'powershell'];

export default function guardHardRules(pi) {
  pi.on('tool_call', async (event, ctx) => {
    try {
      if (!SHELL_TOOLS.includes(event.toolName)) return undefined;
      const command = event.input?.command;
      if (typeof command !== 'string' || !command) {
        return { block: true, reason: 'Blocked (guard-input): the tool call has no command to check, so nothing ran.' };
      }
      const result = evaluateCommand(command, { cwd: ctx?.cwd ?? process.cwd() });
      return result.blocked ? { block: true, reason: result.reason } : undefined;
    } catch (error) {
      return { block: true, reason: `Blocked (guard-error): the hard-rule guard failed (${error?.name ?? 'Error'}), so nothing ran.` };
    }
  });
}
