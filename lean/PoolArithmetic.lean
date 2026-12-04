import GaussianTable
import Init.Omega

namespace HedgePerp

def q32 : Nat := 4294967296
def stepsPerUnit : Nat := 256
def lastNode : Nat := 2048
def maxSlope : Nat := 8388608
def interpolationMargin : Nat := 3279
def u64Max : Nat := 18446744073709551615
def Fits64 (n : Nat) : Prop := n ≤ u64Max

@[irreducible] def node (i : Nat) : Nat := gaussianLossQ32[i]?.getD 1

private theorem list_slopes {xs : List Nat} (h : GaussianSlopes xs) (i : Nat) :
    xs[i+1]?.getD 1 ≤ xs[i]?.getD 1 ∧ xs[i]?.getD 1 - xs[i+1]?.getD 1 ≤ 8388608 := by
  induction h generalizing i with
  | last => cases i <;> exact ⟨Nat.le_refl _, Nat.zero_le _⟩
  | cons low high _ ih =>
    cases i with
    | zero => exact ⟨low, high⟩
    | succ i => simpa only [List.getElem?_cons_succ] using ih i

private theorem cert_last {xs : List Nat} (h : GaussianSlopes xs) :
    xs[xs.length - 1]? = some 1 := by
  induction h with
  | last => rfl
  | cons _ _ _ ih =>
    simp only [List.length_cons, Nat.succ_sub_one, List.getElem?_cons_succ] at *
    exact ih

private theorem node_last : node 2048 = 1 := by
  unfold node
  have h := cert_last gaussianSlopesCert
  rw [gaussianTableSize] at h
  change gaussianLossQ32[2048]? = some 1 at h
  rw [h]
  rfl

private theorem node_tail {i : Nat} (h : lastNode ≤ i) : node i = 1 := by
  by_cases hlast : i = 2048
  · subst i
    exact node_last
  · have hout : gaussianLossQ32.length ≤ i := by
      rw [gaussianTableSize]
      unfold lastNode at h
      omega
    unfold node
    rw [List.getElem?_eq_none_iff.mpr hout]
    rfl

private theorem node_slopes (i : Nat) :
    node (i + 1) ≤ node i ∧ node i - node (i + 1) ≤ 8388608 :=
  by simpa only [node] using list_slopes gaussianSlopesCert i

/-- Q32 interpolation uses the exact fractional numerator, as in lut.rs. -/
def loss (l scaled : Nat) : Int :=
  let i := scaled / l
  let r := scaled % l
  (l : Int) * (node i : Int) - ((node i : Int) - (node (i + 1) : Int)) * (r : Int)

def spread (x y : Nat) : Nat := max x y - min x y
def score (l x y : Nat) : Int := ((min x y : Nat) : Int) * q32 - loss l (spread x y * stepsPerUnit)
def scoreMargin (l x y : Nat) : Int :=
  (l : Int) * (if lastNode ≤ spread x y * stepsPerUnit / l then 1 else interpolationMargin)

theorem loss_tail {l scaled : Nat} (h : lastNode ≤ scaled / l) : loss l scaled = l := by
  unfold loss
  dsimp only
  rw [node_tail h, node_tail (by omega : lastNode ≤ scaled / l + 1)]
  simp

private theorem loss_step (l s : Nat) (hl : 0 < l) :
    loss l (s + 1) ≤ loss l s ∧ loss l s ≤ loss l (s + 1) + maxSlope := by
  let i := s / l
  let r := s % l
  have hr : r < l := Nat.mod_lt _ hl
  have hs : s = i * l + r := by
    have := Nat.div_add_mod s l
    rw [Nat.mul_comm l] at this
    exact this.symm
  have hslope := node_slopes i
  have hslopeInt : (0 : Int) ≤ (node i : Int) - node (i + 1) ∧
      (node i : Int) - node (i + 1) ≤ maxSlope := by unfold maxSlope; omega
  by_cases h : r + 1 < l
  · have hdiv : (s + 1) / l = i := by
      apply Nat.div_eq_of_lt_le
      · omega
      · rw [Nat.add_mul]
        omega
    have hmod : (s + 1) % l = r + 1 := by
      have hh := Nat.div_add_mod (s + 1) l
      rw [hdiv, Nat.mul_comm l] at hh
      omega
    change loss l (s + 1) ≤ (l : Int) * node i - ((node i : Int) - node (i + 1)) * r ∧
      (l : Int) * node i - ((node i : Int) - node (i + 1)) * r ≤ loss l (s + 1) + maxSlope
    unfold loss
    dsimp only
    rw [hdiv, hmod, Int.natCast_add, Int.natCast_one, Int.mul_add, Int.mul_one]
    omega
  · have heq : r + 1 = l := by omega
    have hs' : s + 1 = (i + 1) * l := by rw [Nat.add_mul]; omega
    have hdiv : (s + 1) / l = i + 1 := Nat.div_eq_of_eq_mul_left hl hs'
    have hmod : (s + 1) % l = 0 := by rw [hs', Nat.mul_mod_left]
    change loss l (s + 1) ≤ (l : Int) * node i - ((node i : Int) - node (i + 1)) * r ∧
      (l : Int) * node i - ((node i : Int) - node (i + 1)) * r ≤ loss l (s + 1) + maxSlope
    unfold loss
    dsimp only
    rw [hdiv, hmod]
    simp only [Int.natCast_zero, Int.mul_zero, Int.sub_zero]
    have hcast : (r : Int) + 1 = l := by omega
    have hcancel : (l : Int) * node i - ((node i : Int) - node (i + 1)) * l =
        (l : Int) * node (i + 1) := by
      rw [Int.sub_mul, Int.mul_comm (node i : Int), Int.mul_comm (node (i + 1) : Int)]
      omega
    have hrewrite : ((node i : Int) - node (i + 1)) * l =
        ((node i : Int) - node (i + 1)) * r + ((node i : Int) - node (i + 1)) := by
      rw [← hcast, Int.mul_add, Int.mul_one]
    omega

private theorem loss_bounds (l a b : Nat) (hl : l > 0) (hab : a ≤ b) :
    loss l b ≤ loss l a ∧ loss l a ≤ loss l b + maxSlope * ((b : Int) - a) := by
  induction b with
  | zero =>
    have : a = 0 := by omega
    subst a
    simp
  | succ b ih =>
    by_cases h : a = b + 1
    · subst a
      simp
    · have hprev := ih (by omega)
      have hnext := loss_step l b hl
      rw [Int.natCast_succ, show (b : Int) + 1 - a = (b : Int) - a + 1 by omega,
        Int.mul_add, Int.mul_one]
      omega

private theorem score_step_x (l x y : Nat) (hl : l > 0) :
    score l x y ≤ score l (x + 1) y := by
  by_cases hxy : x < y
  · have hnext : x + 1 ≤ y := by omega
    have hscaled : (y - (x + 1)) * stepsPerUnit + stepsPerUnit = (y - x) * stepsPerUnit := by
      unfold stepsPerUnit
      omega
    have htail := loss_bounds l ((y - (x + 1)) * stepsPerUnit) ((y - x) * stepsPerUnit) hl (by omega)
    simp only [score, spread, Nat.min_eq_left (Nat.le_of_lt hxy), Nat.min_eq_left hnext,
      Nat.max_eq_right (Nat.le_of_lt hxy), Nat.max_eq_right hnext]
    unfold q32 maxSlope stepsPerUnit at *
    omega
  · have hyx : y ≤ x := by omega
    have hnext : y ≤ x + 1 := by omega
    have htail := loss_bounds l ((x - y) * stepsPerUnit) ((x + 1 - y) * stepsPerUnit) hl (by
      unfold stepsPerUnit
      omega)
    simp only [score, spread, Nat.min_eq_right hyx, Nat.min_eq_right hnext,
      Nat.max_eq_left hyx, Nat.max_eq_left hnext]
    omega

private theorem score_mono_x (l x₁ x₂ y : Nat) (hl : l > 0) (hx : x₁ ≤ x₂) :
    score l x₁ y ≤ score l x₂ y := by
  induction x₂ with
  | zero =>
    have : x₁ = 0 := by omega
    simp [this]
  | succ x₂ ih =>
    by_cases heq : x₁ = x₂ + 1
    · simp [heq]
    · exact Int.le_trans (ih (by omega)) (score_step_x l x₂ y hl)

private theorem score_comm (l x y : Nat) : score l x y = score l y x := by
  rw [score, score, spread, spread, Nat.min_comm x y, Nat.max_comm x y]

theorem score_mono (l : Nat) {x₁ x₂ y₁ y₂ : Nat} (hl : l > 0)
    (hx : x₁ ≤ x₂) (hy : y₁ ≤ y₂) : score l x₁ y₁ ≤ score l x₂ y₂ := by
  have h := score_mono_x l y₁ y₂ x₂ hl hy
  rw [score_comm l y₁ x₂, score_comm l y₂ x₂] at h
  exact Int.le_trans (score_mono_x l x₁ x₂ y₁ hl hx) h

structure Pool where
  x : Nat
  y : Nat
  deriving DecidableEq

/-- The extra rounding margin makes every accepted edge strictly increase the
    discrete score, including in the saturated tail. -/
def VerifySwap (l : Nat) (old new : Pool) : Prop :=
  0 ≤ score l new.x new.y ∧
  score l old.x old.y + scoreMargin l old.x old.y ≤ score l new.x new.y

/-- Swap shape uses the same conservation, checked u64 and minimum-output
    conditions as the program. Token-account balance checks are in SPL Token. -/
def Swap (l : Nat) (old new : Pool) : Prop :=
  ∃ (buyYes : Bool) (input output minimum : Nat),
    input > 0 ∧ output > 0 ∧ Fits64 input ∧ Fits64 minimum ∧ output ≥ minimum ∧
    Fits64 new.x ∧ Fits64 new.y ∧
    (if buyYes then new.y = old.y + input ∧ old.x = new.x + output
      else new.x = old.x + input ∧ old.y = new.y + output) ∧ VerifySwap l old new

inductive SwapTrace (l : Nat) : Pool → Pool → Prop where
  | single : Swap l a b → SwapTrace l a b
  | append : SwapTrace l a b → Swap l b c → SwapTrace l a c

private theorem step_increases {l : Nat} {a b : Pool} (hl : l > 0) (h : Swap l a b) :
    score l a.x a.y < score l b.x b.y := by
  obtain ⟨_, _, _, _, _, _, _, _, _, _, _, _, _, h⟩ := h
  have hm : 0 < scoreMargin l a.x a.y := by
    unfold scoreMargin
    split <;> simp [interpolationMargin] <;> omega
  omega

theorem trace_increases {l : Nat} {a b : Pool} (hl : l > 0) (h : SwapTrace l a b) :
    score l a.x a.y < score l b.x b.y := by
  induction h with
  | single h => exact step_increases hl h
  | append _ h ih => exact Int.lt_trans ih (step_increases hl h)

end HedgePerp
