import { mount } from 'svelte';import Tavern from '../src/Tavern.svelte';import { createApi } from './fixture-api';import '../src/app.css';
mount(Tavern,{target:document.getElementById('app')!,props:{api:createApi(async()=> 'test-only-token')}});
