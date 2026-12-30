type Props = { name: string; confirmLabel: string; busy: boolean; onConfirm: () => void; onCancel: () => void };

export function CreateGit({ name, confirmLabel, busy, onConfirm, onCancel }: Props) {
  return (
    <div className="create-git" role="group" aria-label={`Criar git em ${name}`}>
      <p>
        <b>{name}</b> não tem git. Quer criar o git nesta pasta? Os arquivos atuais entram em um primeiro commit, e o diff
        mostra o que mudar depois. Nenhum arquivo seu é alterado.
      </p>
      <div className="actions">
        <button className="button" autoFocus disabled={busy} onClick={onCancel}>Cancelar</button>
        <button className="button primary" disabled={busy} onClick={onConfirm}>{busy ? "Criando…" : confirmLabel}</button>
      </div>
    </div>
  );
}
