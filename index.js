/**
 * Host half of @local/voice-shortcut.
 *
 * Everything this plugin does happens in the renderer: it records audio in the
 * page and hands the WAV to the Host through the speech Remote that the voice
 * input bundle already mounts ({@link ctx.remote.speech}). No Host services are
 * needed here, so this entry exists only to give the bundle a loader row.
 */
export function apply() {}
