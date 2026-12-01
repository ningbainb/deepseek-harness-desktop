import { posix, win32 } from 'node:path';
export function absoluteInput(path, scope) {
    const paths = scope.windows ? win32 : posix;
    const expanded = /^~(?:[/\\]|$)/.test(path) ? paths.join(scope.home, path.slice(1)) : path;
    return paths.resolve(scope.cwd, expanded);
}
/** Return only a rule identifier, suitable for the audit ring. */
export function sensitivePath(path, scope) {
    const normalize = (p) => {
        const abs = absoluteInput(p, scope);
        if (!scope.windows)
            return abs;
        return abs.replace(/^\\\\\?\\/, '').replaceAll('\\', '/').toLowerCase()
            .split('/').map(part => part.replace(/[ .]+$/, '')).join('/');
    };
    const full = normalize(path);
    const home = normalize(scope.home);
    const dshHome = normalize(scope.dshHome);
    const name = full.slice(full.lastIndexOf('/') + 1).split(':')[0];
    for (const directory of ['.ssh', '.aws', '.gnupg', '.kube']) {
        if (full === home + '/' + directory || full.startsWith(home + '/' + directory + '/'))
            return directory.slice(1);
    }
    if (full.startsWith(home + '/') && ['.npmrc', '.pypirc', '.git-credentials'].includes(name)
        && full.slice(home.length + 1).split(':')[0] === name)
        return 'home-credentials';
    if (full === home + '/.docker/config.json' || full.startsWith(home + '/.docker/config.json:'))
        return 'docker-credentials';
    const homeParts = dshHome.split('/');
    const stagedDataIndex = homeParts.lastIndexOf('test-data');
    const testDataRoot = stagedDataIndex === -1 ? dshHome + '/test-data' : homeParts.slice(0, stagedDataIndex + 1).join('/');
    if (full === testDataRoot || full.startsWith(testDataRoot + '/') || full.startsWith(testDataRoot + ':'))
        return 'test-data';
    const dshCredentials = ['.credentials.yaml', 'dsh-ssh.json', 'im-hub.json', 'desktop-credential-key.json'];
    if (dshCredentials.some(file => full === dshHome + '/' + file || full.startsWith(dshHome + '/' + file + ':'))
        || full === home + '/.dsh/dsh-ssh.json' || full.startsWith(home + '/.dsh/dsh-ssh.json:'))
        return 'dsh-credentials';
    if (/^\.env(?:\.|$)/.test(name) && !['.env.example', '.env.template'].includes(name))
        return 'dotenv';
    if (/\.(?:pem|key)$/i.test(name) || name === 'id_rsa' || name === 'id_ed25519')
        return 'private-key';
    if (/(?:^|\/)(?:default|profile \d+)\/(?:network\/)?(?:cookies|login data)(?::|$)/i.test(full))
        return 'browser-credentials';
    return undefined;
}
