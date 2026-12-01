export async function apiJson<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error('请求失败（HTTP ' + response.status + '）');
  return response.json() as Promise<T>;
}

export function postJson<T>(url: string, data: object) {
  return apiJson<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
