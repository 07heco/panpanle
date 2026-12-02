import { sessionToken } from './browser-session';
import { postJson } from './api';

export async function accountRequest<T extends object>(route: string, fields: object = {}) {
  const token = sessionToken();
  if (!token) throw new Error('请先登录');
  const result = await postJson<T & { code: number; msg?: string }>('/api/user/' + route, { ...fields, token });
  if (token !== sessionToken()) throw new Error('登录账号已切换');
  if (result.code !== 0) throw new Error(result.msg || '操作失败，请重试');
  return result;
}

export async function uploadCommunityImage(file: File) {
  if (file.size > 5 * 1024 * 1024) throw new Error('单张图片不能超过 5 MB');
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('无法读取图片'));
    reader.readAsDataURL(file);
  });
  return (await accountRequest<{ url: string }>('community/upload', { data })).url;
}
