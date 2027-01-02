/**
 * What to say when Photoshop runs, has not answered since it started, and the PC has no screen. Windows starts the
 * program, but it does not register for scripting, so every call runs out of time until it is started again with a screen.
 */

/** `classifyError` finds a failure of this kind by the first sentence. */
export const NO_SCREEN_NOTE =
  'Photoshop runs but has not answered, and this computer has no screen now: its Remote Desktop session is closed, or no ' +
  'monitor is connected. A Photoshop that starts without a screen often never answers. Tell the person to connect a ' +
  'screen, then close Photoshop and open it again.';

/** Windows gave up on a Photoshop that did not register for scripting (CO_E_SERVER_EXEC_FAILURE). */
const DID_NOT_REGISTER = /could not attach to Photoshop over COM[\s\S]*\(0x80080005\)/;

export const didNotRegister = (message: string): boolean => DID_NOT_REGISTER.test(message);
