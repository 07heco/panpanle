<script setup lang="ts">
import { onMounted, reactive, shallowRef } from 'vue';
import { errorMessage } from './api';
import { accountRequest, uploadCommunityImage } from './community-api';

const profile = reactive({ nickname: '', bio: '', birthday: '', region: '', avatar: '' });
const busy = shallowRef(false);
const ready = shallowRef(false);
const error = shallowRef('');
const notice = shallowRef('');
async function run(work: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  notice.value = '';
  try { await work(); }
  catch (cause) { error.value = errorMessage(cause); }
  finally { busy.value = false; }
}
function load() {
  return run(async () => {
    Object.assign(profile, (await accountRequest<{ profile: Partial<typeof profile> }>('profile/get')).profile);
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
onMounted(load);
</script>
<template>
  <section>
    <p v-if="error" class="notice" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <button v-if="!ready && error" type="button" @click="load">重新读取资料</button>
    <form v-if="ready" class="form-panel history-controls" @submit.prevent="save">
      <img v-if="profile.avatar" :src="profile.avatar" alt="头像预览" width="48" height="48">
      <label>头像 <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" :disabled="busy" @change="choose"></label>
      <label>昵称 <input v-model="profile.nickname" maxlength="20"></label>
      <label>地区 <input v-model="profile.region" maxlength="20"></label>
      <label>生日 <input v-model="profile.birthday" type="date"></label>
      <label>简介 <textarea v-model="profile.bio" maxlength="200" rows="2"></textarea></label>
      <button type="submit" :disabled="busy">保存资料</button>
    </form>
  </section>
</template>
