import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { type UtilityFile } from '../core/utility-download.ts';
type CardProps = PropsLocale<'chat-artifacts'> & {
    sessionId: string;
    seq: number;
    index: number;
    file: UtilityFile;
};
export declare function UtilityAttachmentCard({ sessionId, seq, index, file, t }: CardProps): import("react").JSX.Element;
export {};
//# sourceMappingURL=UtilityAttachmentCard.d.ts.map