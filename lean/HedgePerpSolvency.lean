import PoolArithmetic

namespace HedgePerp

/-- Returning one reserve while extracting any of the other is impossible.
    More generally a nonempty swap-only path cannot leave both reserves at
    or below their initial balances. Swaps do not move USDC. -/
theorem swap_no_free_lunch {l : Nat} {start finish : Pool} (hl : 0 < l)
    (path : SwapTrace l start finish) :
    ¬ (finish.x ≤ start.x ∧ finish.y ≤ start.y) := by
  intro ⟨hx, hy⟩
  have hm := score_mono l hl hx hy
  have ht := trace_increases hl path
  omega

def delta (startK endK : Nat) : Int := (endK : Int) - (startK : Int)

inductive Side where
  | yes
  | no
  deriving DecidableEq, Repr

def choose (startK endK : Nat) (threshold : Int) : Side :=
  if delta startK endK ≥ threshold then .yes else .no

/-- The unsigned source values are widened to signed i128 before subtraction.
    A YES at a higher threshold implies YES at every lower threshold. -/
theorem funding_delta_sound {startK endK : Nat} (hs : startK < 2^64) (he : endK < 2^64) :
    -(2^64 - 1 : Int) ≤ delta startK endK ∧ delta startK endK ≤ (2^64 - 1 : Int) ∧
    -(2^127 : Int) < delta startK endK ∧ delta startK endK < (2^127 : Int) ∧
    ∀ low high : Int, low ≤ high → choose startK endK high = .yes → choose startK endK low = .yes := by
  unfold delta
  refine ⟨by omega, by omega, by omega, by omega, ?_⟩
  intro low high horder hy
  unfold choose at *
  split at hy
  · rename_i h
    exact ite_eq_left (by unfold delta at *; omega)
  · contradiction

structure Terms where
  startK : Nat
  endSlot : Nat
  threshold : Int
  liquidity : Nat

structure Settlement where
  side : Side
  endK : Nat
  oracleSlot : Nat

structure State where
  vault : Nat
  yesSupply : Nat
  noSupply : Nat
  yesBurned : Nat
  noBurned : Nat
  pool : Pool
  result : Option Settlement

def seedReserve (l : Nat) : Nat := (l * node 0 + q32 - 1) / q32

def balanced (r : Nat) : State := ⟨r, r, r, 0, 0, ⟨r, r⟩, none⟩
def initial (t : Terms) : State := balanced (seedReserve t.liquidity)

def Active (t : Terms) (s : State) (slot : Nat) : Prop :=
  s.result = none ∧ slot < t.endSlot

/-- Atomic accepted instructions, plus unilateral SPL burns and vault
    donations. Holder balances, signer and ownership checks restrict the
    admissible instructions without changing their aggregate effects. -/
inductive Step (t : Terms) : State → State → Prop where
  | mint (s : State) (slot n : Nat)
      (active : Active t s slot) (positive : n > 0)
      (hv : Fits64 (s.vault + n)) (hy : Fits64 (s.yesSupply + n)) (hn : Fits64 (s.noSupply + n)) :
      Step t s { s with vault := s.vault + n, yesSupply := s.yesSupply + n, noSupply := s.noSupply + n }
  | redeem (s : State) (n : Nat) (positive : n > 0)
      (hv : n ≤ s.vault) (hy : n ≤ s.yesSupply) (hn : n ≤ s.noSupply) :
      Step t s { s with vault := s.vault - n, yesSupply := s.yesSupply - n, noSupply := s.noSupply - n }
  | swap (s : State) (slot : Nat) (new : Pool)
      (active : Active t s slot) (accepted : Swap t.liquidity s.pool new) :
      Step t s { s with pool := new }
  | settle (s : State) (slot endK oracleSlot : Nat) (open_ : s.result = none)
      (mature : t.endSlot ≤ slot) (fresh : t.endSlot ≤ oracleSlot) (fits : Fits64 endK) :
      Step t s { s with result := some ⟨choose t.startK endK t.threshold, endK, oracleSlot⟩ }
  | claimYes (s : State) (r : Settlement) (n : Nat) (settled : s.result = some r)
      (wins : r.side = .yes) (positive : n > 0) (hv : n ≤ s.vault) (hy : n ≤ s.yesSupply) :
      Step t s { s with vault := s.vault - n, yesSupply := s.yesSupply - n }
  | claimNo (s : State) (r : Settlement) (n : Nat) (settled : s.result = some r)
      (wins : r.side = .no) (positive : n > 0) (hv : n ≤ s.vault) (hn : n ≤ s.noSupply) :
      Step t s { s with vault := s.vault - n, noSupply := s.noSupply - n }
  | burnYes (s : State) (n : Nat) (hy : n ≤ s.yesSupply) :
      Step t s { s with yesSupply := s.yesSupply - n, yesBurned := s.yesBurned + n }
  | burnNo (s : State) (n : Nat) (hn : n ≤ s.noSupply) :
      Step t s { s with noSupply := s.noSupply - n, noBurned := s.noBurned + n }
  | donate (s : State) (n : Nat) (hv : Fits64 (s.vault + n)) :
      Step t s { s with vault := s.vault + n }

inductive Reachable (t : Terms) : State → Prop where
  | start : Reachable t (initial t)
  | next : Reachable t a → Step t a b → Reachable t b

inductive Execution (t : Terms) : State → State → Prop where
  | refl : Execution t s s
  | next : Execution t a b → Step t b c → Execution t a c

def winningSupply (s : State) (side : Side) : Nat :=
  match side with | .yes => s.yesSupply | .no => s.noSupply

def Solvent (s : State) : Prop :=
  match s.result with
  | none => s.yesSupply + s.yesBurned = s.noSupply + s.noBurned ∧ s.yesSupply + s.yesBurned ≤ s.vault
  | some r => winningSupply s r.side ≤ s.vault

private theorem solvent_step {t : Terms} {a b : State} (h : Step t a b) (ha : Solvent a) : Solvent b := by
  cases h with
  | mint _ _ active _ _ _ _ =>
    simp [Solvent, active.1] at ha ⊢
    omega
  | redeem _ _ _ _ _ =>
    cases h : a.result with
    | none => simp [Solvent, h] at ha ⊢; omega
    | some r => cases hr : r.side <;> simp [Solvent, winningSupply, h, hr] at ha ⊢ <;> omega
  | swap _ _ active _ => simpa [Solvent, active.1] using ha
  | settle _ k _ hopen _ _ _ =>
    simp [Solvent, hopen] at ha
    cases choose t.startK k t.threshold <;> simp [Solvent, winningSupply] <;> omega
  | claimYes _ _ hs hw _ _ _ => simp [Solvent, winningSupply, hs, hw] at ha ⊢; omega
  | claimNo _ _ hs hw _ _ _ => simp [Solvent, winningSupply, hs, hw] at ha ⊢; omega
  | burnYes _ _ =>
    cases h : a.result with
    | none => simp [Solvent, h] at ha ⊢; omega
    | some r => cases hr : r.side <;> simp [Solvent, winningSupply, h, hr] at ha ⊢ <;> omega
  | burnNo _ _ =>
    cases h : a.result with
    | none => simp [Solvent, h] at ha ⊢; omega
    | some r => cases hr : r.side <;> simp [Solvent, winningSupply, h, hr] at ha ⊢ <;> omega
  | donate _ _ =>
    cases h : a.result with
    | none => simp [Solvent, h] at ha ⊢; omega
    | some r => cases hr : r.side <;> simp [Solvent, winningSupply, h, hr] at ha ⊢ <;> omega

private theorem solvent_balanced (r : Nat) : Solvent (balanced r) := by
  change r + 0 = r + 0 ∧ r + 0 ≤ r
  exact ⟨rfl, Nat.le_refl r⟩

/-- Vault coverage holds for the entire accepted instruction history. Before
    settlement, total supply on each side plus unilateral burns is equal. -/
theorem solvency_preserved {t : Terms} {s : State} (reachable : Reachable t s) : Solvent s := by
  induction reachable with
  | start => exact solvent_balanced (seedReserve t.liquidity)
  | next _ step ih => exact solvent_step step ih

theorem winning_claim_covered {t : Terms} {s : State} {r : Settlement} (n : Nat)
    (reachable : Reachable t s) (settled : s.result = some r) (held : n ≤ winningSupply s r.side) :
    n ≤ s.vault := by
  have h := solvency_preserved reachable
  exact Nat.le_trans held (by simpa [Solvent, settled] using h)

private theorem settled_step {t : Terms} {a b : State} {r : Settlement}
    (h : Step t a b) (fixed : a.result = some r) : b.result = some r := by
  cases h with
  | settle _ _ _ open_ _ _ _ => simp [open_] at fixed
  | _ => exact fixed

private theorem settled_trace {t : Terms} {a b : State} {r : Settlement}
    (trace : Execution t a b) (fixed : a.result = some r) : b.result = some r := by
  induction trace with
  | refl => exact fixed
  | next _ step ih => exact settled_step step ih

private theorem result_sound {t : Terms} {s : State} {r : Settlement}
    (reachable : Reachable t s) (res : s.result = some r) :
    r.side = choose t.startK r.endK t.threshold := by
  induction reachable with
  | start => cases res
  | next _ step ih =>
    cases step with
    | settle _ _ _ _ _ _ _ => cases res; rfl
    | _ => exact ih res

/-- The exact sampled end index and threshold decide the result, once.
    Any further accepted instruction sequence preserves the full record. -/
theorem settle_unique_terminal {t : Terms} {a b : State} {r : Settlement}
    (reachable : Reachable t a) (fixed : a.result = some r) (trace : Execution t a b) :
    r.side = choose t.startK r.endK t.threshold ∧ b.result = some r :=
  ⟨result_sound reachable fixed, settled_trace trace fixed⟩

#print axioms solvency_preserved
#print axioms swap_no_free_lunch
#print axioms funding_delta_sound
#print axioms settle_unique_terminal

end HedgePerp
