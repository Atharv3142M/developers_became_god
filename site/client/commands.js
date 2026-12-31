// The commands the site shows. The skill page, the lists and the build use the
// same functions, so a copied command is always the one the page shows.
// Null when a name could mean something else to a shell.

const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/;
const ARGUMENT = /^[A-Za-z0-9.][A-Za-z0-9._/-]*$/;

/** The plan command for one or more skills of a source. */
export function planCommand(alias, commit, skills) {
  if (!REPOSITORY.test(alias) || skills.length === 0 || !skills.every((name) => ARGUMENT.test(name))) return null;
  return `dbg-skills plan ${alias} --ref ${commit} --skill ${skills.join(',')} --output plan.json`;
}

/** The inspect command for one skill. It prints what DBG knows and installs nothing. */
export function inspectCommand(alias, commit, skill) {
  if (!REPOSITORY.test(alias) || !ARGUMENT.test(skill)) return null;
  return `dbg-skills passport ${alias} --ref ${commit} --skill ${skill}`;
}
