import type { StepScript } from '../stepScript'

/**
 * Does the person want signing in to be seen? When their own steps include it, the film starts signed out and shows it
 * (the password blurred, as always). Only when it is not one of their steps does the recording stay signed in from the
 * check.
 */

const SIGN_IN = /\b(?:log(?:s|ged|ging)?[\s-]?(?:in|on)(?:to)?|login|sign(?:s|ed|ing)?[\s-]?(?:in|on|up)(?:to)?|authenticat(?:e|es|ing))\b/i

export const asksToSignIn = (script: StepScript | null | undefined): boolean =>
  !!script?.items.some((i) => i.login || SIGN_IN.test(i.said) || i.atoms.some((a) => 'label' in a && SIGN_IN.test(a.label)))
