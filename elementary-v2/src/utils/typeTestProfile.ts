import { hasSavedProfile, readProfile, saveProfile, type Profile } from './profile'
import { readTypeResult, type TypeResult } from './typeTest'

export interface TypeTestProfile extends Profile {
  typeTest?: TypeResult
  /** The quiz alone has not completed the separate entry-profile setup. */
  typeTestOnly?: true
}

export const readProfileTypeResult = (): TypeResult | null => readTypeResult((readProfile() as TypeTestProfile).typeTest)

export function saveProfileTypeResult(result: TypeResult): boolean {
  const profile: TypeTestProfile = {
    ...readProfile(),
    ...(!hasSavedProfile() && { typeTestOnly: true }),
    typeTest: result,
  }
  saveProfile(profile)
  const saved = readProfileTypeResult()
  return saved?.primary === result.primary && saved.secondary === result.secondary
}
