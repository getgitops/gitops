/**
 * Estado compartido del modal "Conectar un agente". El layout monta una única instancia de
 * `ConnectAgentModal` y cualquier sitio (navbar, ⌘K, perfil, cards) lo abre con `openConnectAgent()`.
 * Solo se usa desde el cliente (eventos de clic), no durante el SSR.
 */
export const connectAgent = $state({ open: false });

export function openConnectAgent() {
  connectAgent.open = true;
}
