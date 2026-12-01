interface JsonResponse {
  writeHead(status: number, headers: Record<string, string>): void
  end(body?: string): void
}

export function sendJson(response: JsonResponse, statusCode: number, body: unknown): void {
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(body))
}
