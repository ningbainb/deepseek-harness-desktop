declare const paths: {
    link: string;
    next: string;
    approval: string;
    return: string;
    review: string;
    add: string;
    close: string;
    book: string;
    shirt: string;
    game: string;
    studio: string;
    check: string;
    lock: string;
    star: string;
};
export declare function IslandIcon({ name, size }: {
    name: keyof typeof paths;
    size?: number;
}): import("react").JSX.Element;
export {};
