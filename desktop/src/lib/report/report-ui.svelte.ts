/** Whether the "Report a problem" dialog is open. A module-level rune so the sidebar, Home and Settings can all open it. */
export const reportUi = $state<{ open: boolean }>({ open: false });

export function openReport(): void {
  reportUi.open = true;
}
