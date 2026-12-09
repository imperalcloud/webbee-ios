import React from 'react';
import ReactDOM from 'react-dom/client';
import { registerAllComponents } from '@imperal/ui-kit';
import App from './App';
import './styles/index.css';

registerAllComponents();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
