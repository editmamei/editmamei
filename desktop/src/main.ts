import './app.css';
import { mount } from 'svelte';
import App from './App.svelte';
import { watchErrors } from './lib/report/app-errors';

// Remembers the window's own errors for "Report a problem" (sent only in a report the person sends).
watchErrors();

export default mount(App, { target: document.getElementById('app')! });
