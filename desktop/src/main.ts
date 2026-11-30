import './app.css';
import { mount } from 'svelte';
import App from './App.svelte';
import Companion from './screens/Companion.svelte';
import { handoffIdFromSearch } from './lib/handoff';

// The Mark up window is this same page opened with ?handoff=<id>.
const handoff = handoffIdFromSearch(window.location.search);
const target = document.getElementById('app')!;

export default handoff ? mount(Companion, { target, props: { id: handoff } }) : mount(App, { target });
