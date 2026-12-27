export interface PlatformFacts { userAgent: string; standalone: boolean; touchPoints: number }

/** What the running browser tells us, in the form `needsHomeScreenHint` needs. */
export const platformFacts = (): PlatformFacts => ({
  userAgent: navigator.userAgent,
  standalone: matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true,
  touchPoints: navigator.maxTouchPoints,
})

/**
 * On iPhone and iPad, Safari and the Home Screen app keep separate storage: data entered in one is invisible
 * in the other. So the welcome screen asks people to set up from the Home Screen app.
 */
export function needsHomeScreenHint({ userAgent, standalone, touchPoints }: PlatformFacts): boolean {
  if (standalone) return false
  const ios = /iPhone|iPad|iPod/.test(userAgent)
  // An iPad that requests desktop sites reports itself as a Mac; a Mac has no touch screen.
  const desktopModeIpad = /Macintosh/.test(userAgent) && touchPoints > 1
  return ios || desktopModeIpad
}
