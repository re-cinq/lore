import * as vscode from "vscode";
import * as pairing from "./pairing-auth.js";

/** Sign-in and sign-out run against the editor's SecretStorage; the session never touches settings or git config (FR-411). */
export function authSubscriptions(
  secrets: vscode.SecretStorage,
  onAuthChanged: () => void,
): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand("lore.signIn", () =>
      runSignIn(secrets, onAuthChanged),
    ),
    vscode.commands.registerCommand("lore.signOut", () =>
      runSignOut(secrets, onAuthChanged),
    ),
  ];
}

async function runSignIn(
  secrets: vscode.SecretStorage,
  onAuthChanged: () => void,
): Promise<void> {
  try {
    await pairing.signIn({
      ...authDepsFor(secrets),
      showPairing: showPairingPrompt,
    });
    void vscode.window.showInformationMessage("Lore: signed in.");
    onAuthChanged();
  } catch (err) {
    void vscode.window.showErrorMessage(
      `Lore: sign-in failed: ${err instanceof Error ? err.message : err}`,
    );
  }
}

function showPairingPrompt({ code, url }: pairing.PairingPrompt): void {
  void vscode.window.showInformationMessage(
    `Lore: confirm pairing code ${code} in your browser.`,
  );
  void vscode.env.openExternal(vscode.Uri.parse(url));
}

async function runSignOut(
  secrets: vscode.SecretStorage,
  onAuthChanged: () => void,
): Promise<void> {
  await pairing.signOut(authDepsFor(secrets));
  void vscode.window.showInformationMessage("Lore: signed out.");
  onAuthChanged();
}

export function authDepsFor(secrets: vscode.SecretStorage): pairing.AuthDeps {
  return {
    secrets,
    config: vscode.workspace.getConfiguration("lore"),
  };
}
