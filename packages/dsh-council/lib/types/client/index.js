import { councilEventSource } from "./sdk-adapter.js";
import { councilCommand } from "../core/protocol.js";
import { CouncilDock } from "./CouncilDock.js";
import { dictionaries } from "./locales.js";
export const inject = ['slots', 'locale', 'sessions'];
export function apply(ctx) {
    ctx.effect(() => ctx.locale.register(councilCommand, dictionaries), 'council translations');
    ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
        name: 'conversation.chat.commandview', key: councilCommand,
    }, () => null));
    ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
        name: 'conversation.input.dock', id: councilCommand, locale: councilCommand,
        inject: sessionId => ({ source: councilEventSource(ctx, sessionId) }),
    }, CouncilDock));
}
