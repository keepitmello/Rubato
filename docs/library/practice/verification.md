# When to ask for an independent verifier

What would it cost to miss a mistake until after delivery? For a draft, the owner's checks usually give you enough to react to. For an ordinary feature, a fresh reviewer can try it once there's something to use.

When the mistake would be expensive to undo, ask for a **standing verifier** from the start. Data migrations, account permissions and payments are good examples. The verifier works out what could go wrong from your goal and the actual system before reading the builder's explanation.

> Move the bookings to the new system. Have someone check independently that every guest still has the right seat.

An owner might compare the number of bookings before and after the move. A verifier could swap two seats in a test copy. The count still matches. If the check passes, the team has learned something about the check itself: it needs to compare each guest with their seat.

The verifier sends a reproducible problem directly to the owner. The owner fixes it and the verifier tries again on the changed version. Ask which cases the verifier ran and which they couldn't run. An unavailable test system and a wrong seat call for different next steps.

If the same dispute keeps coming back after two or three rounds, the lead steps in. The question to settle is which remaining problem could change your decision to use the result.
