<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, shallowRef } from 'vue';
import { errorMessage } from './api';
import { sessionToken } from './browser-session';
import { accountRequest, uploadCommunityImage } from './community-api';

const profile = reactive({ nickname: '', bio: '', birthday: '', region: '', avatar: '' });
const busy = shallowRef(false);
const ready = shallowRef(false);
const error = shallowRef('');
const notice = shallowRef('');
const accountName = shallowRef('');
async function run(work: () => Promise<void>) {
  if (busy.value) return;
  const token = sessionToken();
  busy.value = true;
  error.value = '';
  notice.value = '';
  try { await work(); }
  catch (cause) { if (sessionToken() === token) error.value = errorMessage(cause); }
  finally {
    busy.value = false;
    const current = sessionToken();
    if (token !== current && current) void load();
  }
}
function load() {
  return run(async () => {
    const result = await accountRequest<{ profile: Partial<typeof profile> }>('profile/get');
    Object.assign(profile, { nickname: '', bio: '', birthday: '', region: '', avatar: '' }, result.profile);
    ready.value = true;
  });
}
async function choose(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) await run(async () => { profile.avatar = await uploadCommunityImage(file); });
  input.value = '';
}
function save() {
  return run(async () => {
    Object.assign(profile, (await accountRequest<{ profile: typeof profile }>('profile/save', profile)).profile);
    notice.value = '个人资料已保存';
  });
}
let owner = '';
function syncProfile() {
  const current = sessionToken();
  accountName.value = document.querySelector('#user-session b')?.textContent || '';
  if (current === owner) return;
  owner = current;
  ready.value = false;
  if (current) void load();
}
onMounted(() => {
  syncProfile();
  document.addEventListener('panpanle:account-changed', syncProfile);
});
onBeforeUnmount(() => document.removeEventListener('panpanle:account-changed', syncProfile));
</script>
<template>
  <section class="profile-layout">
    <header><h2>👤 用户资料</h2><span>昵称与头像会显示在社区发言中</span></header>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <button v-if="!ready && error" type="button" @click="load">重新读取资料</button>
    <form v-if="ready" class="profile-card" @submit.prevent="save">
      <div class="avatar-column">
        <img v-if="profile.avatar" :src="profile.avatar" alt="头像预览" width="96" height="96">
        <span v-else class="avatar-placeholder" aria-hidden="true">👤</span>
        <label class="avatar-input">更换头像<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" :disabled="busy" @change="choose"></label>
        <button type="button" :disabled="busy || !profile.avatar" @click="profile.avatar = ''">移除</button>
      </div>
      <div class="profile-fields">
        <label>ID <input :value="accountName" readonly></label>
        <label>昵称 <input v-model="profile.nickname" maxlength="20" placeholder="社区里显示的名字（选填）"></label>
        <label>生日 <input v-model="profile.birthday" type="date"></label>
        <label>地区 <input v-model="profile.region" maxlength="20" placeholder="如 广东 深圳"></label>
        <label>简介 <textarea v-model="profile.bio" maxlength="200" rows="3"></textarea></label>
        <button type="submit" :disabled="busy">保存资料</button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.profile-layout { width: 100%; max-width: 920px; margin: 0 auto; padding: 16px 18px 26px; }
.profile-layout header { display: flex; align-items: baseline; gap: 12px; margin-bottom: 10px; }
.profile-layout h2 { font-size: 14px; color: var(--yellow); }
.profile-layout header span { color: var(--dim); }
.profile-card { display: flex; gap: 22px; padding: 18px 20px; border: 1px solid var(--border); border-radius: 7px; background: var(--panel); }
.avatar-column { display: grid; align-content: start; justify-items: center; width: 132px; gap: 8px; }
.avatar-column img, .avatar-placeholder { width: 96px; height: 96px; border-radius: 50%; object-fit: cover; background: var(--panel2); }
.avatar-placeholder { display: grid; place-items: center; font-size: 48px; }
.avatar-input { position: relative; cursor: pointer; }
.avatar-input input { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; }
.avatar-input:focus-within { outline: 1px solid var(--accent); }
.profile-fields { display: grid; flex: 1; gap: 8px; min-width: 0; }
.profile-fields label { display: grid; grid-template-columns: 54px 1fr; align-items: center; }
.profile-fields :is(input, textarea), .profile-card button { padding: 6px 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--panel2); color: var(--text); font: inherit; }
.profile-fields input { border-radius: 6px; }
.profile-fields button { justify-self: end; cursor: pointer; }
@media (min-width: 901px) {
  .profile-card { padding: 16px 18px; }
}
@media (max-width: 760px) {
  .profile-card { flex-direction: column; gap: 14px; padding: 14px; }
  .avatar-column { width: 100%; justify-items: start; }
  .profile-fields label { grid-template-columns: minmax(0, 1fr); gap: 4px; }
  .profile-fields :is(input, textarea, button), .avatar-input { min-height: 44px; font-size: 16px; }
}
</style>
