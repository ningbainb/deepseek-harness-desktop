interface JsonResponse {
    writeHead(status: number, headers: Record<string, string>): void;
    end(body?: string): void;
}
export declare function sendJson(response: JsonResponse, statusCode: number, body: unknown): void;
export {};
//# sourceMappingURL=no-store-json-response.d.ts.map