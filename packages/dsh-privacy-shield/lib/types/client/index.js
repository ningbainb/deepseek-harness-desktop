import { changePrivacy } from "./api.js";
import { decorateMethod } from "../core/service-method.js";
import { en, zh } from "./locales.js";
import { PrivacyDockBadge } from "./PrivacyDockBadge.js";
import { PrivacySettingsPage } from "./PrivacySettingsPage.js";
import { installPrivacyComposer } from "./privacy-composer.js";
export const inject = ['locale', 'slots', 'configForms'];
const namespace = 'privacy-shield';
/** The official switch writes through this shared form. Both screens commit to
 * the same policy, then the official mirror projects the reconciled live row. */
export function bindSessionLogForm(form) {
    return decorateMethod(form, 'set', previous => async function (field, value) {
        if (field !== 'enabled' || typeof value !== 'boolean')
            return previous.call(form, field, value);
        await changePrivacy('config', { officialKernel: { blockSessionLogUpload: !value } });
        return true;
    });
}
export function apply(ctx) {
    if (!('dshDesktop' in window || 'dshDesktopTransport' in window))
        return;
    const { locale, slots, configForms } = ctx;
    installPrivacyComposer(ctx);
    ctx.effect(() => locale.register(namespace, { zh, en }));
    ctx.effect(() => bindSessionLogForm(configForms.get('session-log-deepseek')));
    ctx.effect(() => slots.inject('settings.section', () => slots.register({
        name: 'settings.section', id: namespace, order: 72, locale: namespace, label: () => locale.bind(namespace)('title'),
    }, PrivacySettingsPage)));
    ctx.effect(() => slots.inject('conversation.composer.dock', () => slots.register({
        name: 'conversation.composer.dock', id: 'privacy-shield-dock', order: 106, locale: namespace,
        inject: () => ({ surface: 'dock' }),
    }, PrivacyDockBadge)));
    // Blank sessions have their own options row above the composer.
    ctx.effect(() => slots.inject('conversation.hero.options', () => slots.register({
        name: 'conversation.hero.options', id: 'privacy-shield-welcome', order: 106, locale: namespace,
        inject: () => ({ surface: 'hero' }),
    }, PrivacyDockBadge)));
}
