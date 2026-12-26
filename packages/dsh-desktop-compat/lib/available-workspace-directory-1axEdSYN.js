import { isAbsolute, relative } from "node:path";
import { realpath, stat } from "node:fs/promises";
//#region src/workspace-directory.ts
/**
* Resolve the primary directory at the moment of use. DSH 0.4 stores that
* authority on the environment. Neither a stale path nor another resource
* can authorize access when the environment has been removed or changed.
*/
function workspaceDirectory(registry, workspace) {
	if (!workspace) return void 0;
	try {
		const path = "defaultEnvironmentId" in workspace ? workspace.defaultEnvironmentId && registry?.environments?.mainDirectory(workspace.defaultEnvironmentId) : workspace.path;
		return typeof path === "string" && isAbsolute(path) ? path : void 0;
	} catch {
		return;
	}
}
//#endregion
//#region src/available-workspace-directory.ts
/** Scheduled work and session imports must still have a live directory at dispatch. */
async function availableWorkspaceDirectory(registry, workspace) {
	if (!workspace) return;
	const root = workspaceDirectory(registry, workspace);
	if (!root) return;
	try {
		if (workspace.status) {
			if (await workspace.status() !== "ok") return;
		} else {
			const canonical = await realpath(root);
			if (relative(root, canonical) !== "" || !(await stat(canonical)).isDirectory()) return;
		}
		if (root === workspaceDirectory(registry, workspace)) return root;
	} catch {
		return;
	}
}
/** DSH 0.4 checks session ownership, but allows attaching sessions from other
* directories. Desktop imports must also keep their original project boundary. */
async function attachProjectSession(registry, workspace, id, cwd) {
	if (!cwd) throw new Error("Imported session has no cwd");
	if (!isAbsolute(cwd)) throw new Error("Session cwd does not resolve to an absolute directory");
	const canonical = await realpath(cwd).catch(() => void 0);
	const directory = await availableWorkspaceDirectory(registry, workspace);
	if (!canonical || !directory) throw new Error("Session cwd or workspace does not resolve to a live directory");
	if (relative(directory, canonical) !== "") throw new Error("Session cwd resolves to a different project directory");
	await workspace.attachSession(id);
}
//#endregion
export { availableWorkspaceDirectory as n, workspaceDirectory as r, attachProjectSession as t };
