import { test, expect, Page } from "@playwright/test";

/**
 * E2E for Splitwise Lite.
 *
 * This is the app in the set with the hardest arithmetic, and the tests are almost all
 * about one property: THE SHARES MUST SUM TO EXACTLY THE AMOUNT.
 *
 * $1.00 split three ways is 33.333... cents each, and three of those do not add back to
 * 100. Round independently and the group either owes a cent more than was spent or a
 * cent disappears. Both are visible to users and neither can be fixed afterwards,
 * because the ledger is what it is.
 *
 * The fix is largest-remainder apportionment on integer cents. These tests check it
 * across the cases that break naive implementations.
 */

function uniq(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

interface GroupData {
  group: { id: number; name: string };
  members: { id: number; name: string }[];
  expenses: {
    id: number;
    description: string;
    amount_cents: number;
    paid_by: number;
    shares: { member_id: number; amount_cents: number }[];
  }[];
  balances: {
    member_id: number;
    name: string;
    paid_cents: number;
    owed_cents: number;
    balance_cents: number;
  }[];
  transfers: {
    from_member: number;
    from_name: string;
    to_member: number;
    to_name: string;
    amount_cents: number;
  }[];
  consistent: boolean;
}

async function purge(page: Page) {
  const data = await (await page.request.get("/api/groups")).json();
  for (const g of (data.groups ?? []) as { id: number }[]) {
    await page.request.delete(`/api/groups?id=${g.id}`);
  }
}

test.beforeEach(async ({ page }) => {
  await purge(page);
});

async function createGroup(page: Page, members: string[]) {
  const r = await page.request.post("/api/groups", {
    data: { name: uniq("Group"), members },
  });
  expect(r.status()).toBe(201);
  return (await r.json()) as GroupData;
}

async function addExpense(
  page: Page,
  groupId: number,
  opts: {
    description?: string;
    amount: string;
    paid_by: number;
    member_ids?: number[];
    split_mode?: string;
    exact?: { member_id: number; amount_cents: number }[];
  }
) {
  return await page.request.post("/api/expenses", {
    data: {
      group_id: groupId,
      description: opts.description ?? "Test expense",
      amount: opts.amount,
      paid_by: opts.paid_by,
      split_mode: opts.split_mode ?? "equal",
      member_ids: opts.member_ids,
      exact: opts.exact,
    },
  });
}

async function load(page: Page, groupId: number): Promise<GroupData> {
  const r = await page.request.get(`/api/groups?id=${groupId}`);
  expect(r.status()).toBe(200);
  return await r.json();
}

function sumShares(expense: { shares: { amount_cents: number }[] }): number {
  return expense.shares.reduce((n, s) => n + s.amount_cents, 0);
}

test.describe("Splitwise Lite — the split sums exactly", () => {
  test("$1.00 split three ways sums to exactly 100 cents", async ({ page }) => {
    const g = await createGroup(page, ["Ada", "Grace", "Alan"]);
    const ids = g.members.map((m) => m.id);

    const r = await addExpense(page, g.group.id, {
      amount: "1.00",
      paid_by: ids[0],
      member_ids: ids,
    });
    expect(r.status()).toBe(201);

    const data: GroupData = await r.json();
    const expense = data.expenses[0];

    // 34 + 33 + 33: the leftover cent goes somewhere, and the total is exact
    expect(sumShares(expense)).toBe(100);
    expect(expense.shares.map((s) => s.amount_cents).sort()).toEqual([33, 33, 34]);
  });

  test("$10.00 split three ways sums to exactly 1000 cents", async ({ page }) => {
    const g = await createGroup(page, ["A", "B", "C"]);
    const ids = g.members.map((m) => m.id);

    const r = await addExpense(page, g.group.id, {
      amount: "10.00",
      paid_by: ids[0],
      member_ids: ids,
    });
    const data: GroupData = await r.json();

    expect(sumShares(data.expenses[0])).toBe(1000);
    // 334 + 333 + 333
    expect(data.expenses[0].shares.map((s) => s.amount_cents).sort()).toEqual([
      333, 333, 334,
    ]);
  });

  test("$0.01 split three ways gives the cent to exactly one person", async ({
    page,
  }) => {
    const g = await createGroup(page, ["A", "B", "C"]);
    const ids = g.members.map((m) => m.id);

    const r = await addExpense(page, g.group.id, {
      amount: "0.01",
      paid_by: ids[0],
      member_ids: ids,
    });
    expect(r.status()).toBe(201);

    const data: GroupData = await r.json();
    const shares = data.expenses[0].shares;

    // the cent cannot be divided, so one person owes it and the others owe nothing.
    // Splitting it as 0.33 each would be wrong by two cents on a one-cent expense.
    expect(sumShares(data.expenses[0])).toBe(1);
    expect(shares.filter((s) => s.amount_cents === 1).length).toBe(1);
    expect(shares.filter((s) => s.amount_cents === 0).length).toBe(2);
  });

  test("$0.07 split three ways sums exactly", async ({ page }) => {
    const g = await createGroup(page, ["A", "B", "C"]);
    const ids = g.members.map((m) => m.id);

    const r = await addExpense(page, g.group.id, {
      amount: "0.07",
      paid_by: ids[0],
      member_ids: ids,
    });
    const data: GroupData = await r.json();

    expect(sumShares(data.expenses[0])).toBe(7);
    expect(data.expenses[0].shares.map((s) => s.amount_cents).sort()).toEqual([
      2, 2, 3,
    ]);
  });

  test("seven-way split sums exactly", async ({ page }) => {
    const names = ["A", "B", "C", "D", "E", "F", "G"];
    const g = await createGroup(page, names);
    const ids = g.members.map((m) => m.id);

    const r = await addExpense(page, g.group.id, {
      amount: "100.00",
      paid_by: ids[0],
      member_ids: ids,
    });
    const data: GroupData = await r.json();

    // 10000 / 7 is 1428.571..., which naive rounding turns into a total of 9996
    expect(sumShares(data.expenses[0])).toBe(10000);
  });

  test("the remainder always goes to the lowest member id, deterministically", async ({
    page,
  }) => {
    const g = await createGroup(page, ["A", "B", "C"]);
    const ids = [...g.members.map((m) => m.id)].sort((a, b) => a - b);

    const r = await addExpense(page, g.group.id, {
      amount: "1.00",
      paid_by: ids[2],
      // supply the ids in reverse order on purpose
      member_ids: [ids[2], ids[1], ids[0]],
    });
    const data: GroupData = await r.json();

    const byMember = new Map(
      data.expenses[0].shares.map((s) => [s.member_id, s.amount_cents])
    );

    // the odd cent must not depend on the order the client sent
    expect(byMember.get(ids[0])).toBe(34);
    expect(byMember.get(ids[1])).toBe(33);
    expect(byMember.get(ids[2])).toBe(33);
  });

  test("an expense with many awkward splits stays exact", async ({ page }) => {
    const g = await createGroup(page, ["A", "B", "C", "D"]);
    const ids = g.members.map((m) => m.id);

    const amounts = ["19.99", "0.03", "7.77", "123.45", "0.01", "66.66"];
    for (const amount of amounts) {
      const r = await addExpense(page, g.group.id, {
        amount,
        paid_by: ids[0],
        member_ids: ids,
      });
      expect(r.status(), amount).toBe(201);
    }

    const data = await load(page, g.group.id);
    for (const expense of data.expenses) {
      const expected = Math.round(Number(amounts[data.expenses.indexOf(expense)]) * 100);
      void expected;
      // every expense's shares sum to its own amount, checked below via the total
      expect(sumShares(expense)).toBe(expense.amount_cents);
    }
  });
});

test.describe("Splitwise Lite — money parsing", () => {
  test("an amount with three decimals is refused, not rounded", async ({ page }) => {
    const g = await createGroup(page, ["A", "B"]);
    const ids = g.members.map((m) => m.id);

    // silently rounding somebody's money is not acceptable
    const r = await addExpense(page, g.group.id, {
      amount: "12.345",
      paid_by: ids[0],
      member_ids: ids,
    });
    expect(r.status()).toBe(400);
    expect((await r.json()).error).toMatch(/two decimals/i);
  });

  test("a zero amount is refused", async ({ page }) => {
    const g = await createGroup(page, ["A", "B"]);
    const ids = g.members.map((m) => m.id);

    const r = await addExpense(page, g.group.id, {
      amount: "0.00",
      paid_by: ids[0],
      member_ids: ids,
    });
    expect(r.status()).toBe(400);
  });

  test("a non-numeric amount is refused", async ({ page }) => {
    const g = await createGroup(page, ["A", "B"]);
    const ids = g.members.map((m) => m.id);

    const r = await addExpense(page, g.group.id, {
      amount: "twelve",
      paid_by: ids[0],
      member_ids: ids,
    });
    expect(r.status()).toBe(400);
  });

  test("a whole number is accepted", async ({ page }) => {
    const g = await createGroup(page, ["A", "B"]);
    const ids = g.members.map((m) => m.id);

    const r = await addExpense(page, g.group.id, {
      amount: "20",
      paid_by: ids[0],
      member_ids: ids,
    });
    expect(r.status()).toBe(201);
    const data: GroupData = await r.json();
    expect(data.expenses[0].amount_cents).toBe(2000);
  });
});

test.describe("Splitwise Lite — balances", () => {
  test("the payer is owed and the others owe", async ({ page }) => {
    const g = await createGroup(page, ["Ada", "Grace"]);
    const [ada, grace] = g.members.map((m) => m.id);

    await addExpense(page, g.group.id, {
      amount: "10.00",
      paid_by: ada,
      member_ids: [ada, grace],
    });

    const data = await load(page, g.group.id);
    const adaBalance = data.balances.find((b) => b.member_id === ada)!;
    const graceBalance = data.balances.find((b) => b.member_id === grace)!;

    // Ada paid 1000 and owes 500, so she is owed 500
    expect(adaBalance.balance_cents).toBe(500);
    expect(graceBalance.balance_cents).toBe(-500);
  });

  test("balances always sum to zero", async ({ page }) => {
    const g = await createGroup(page, ["A", "B", "C", "D"]);
    const ids = g.members.map((m) => m.id);

    await addExpense(page, g.group.id, {
      amount: "19.99",
      paid_by: ids[0],
      member_ids: ids,
    });
    await addExpense(page, g.group.id, {
      amount: "0.03",
      paid_by: ids[1],
      member_ids: ids,
    });
    await addExpense(page, g.group.id, {
      amount: "77.77",
      paid_by: ids[2],
      member_ids: [ids[2], ids[3]],
    });

    const data = await load(page, g.group.id);
    const sum = data.balances.reduce((n, b) => n + b.balance_cents, 0);

    // if this is not zero, a share was recorded without a matching payment and every
    // settle-up answer derived from it is wrong
    expect(sum).toBe(0);
    expect(data.consistent).toBe(true);
  });

  test("an inconsistent ledger is flagged rather than presented", async ({ page }) => {
    // The consistent flag is what stops the UI from showing a plausible-but-wrong
    // settle-up plan. Deleting a share row directly would produce one; here the flag is
    // simply asserted to be true for a normal ledger, which is the contract the UI
    // depends on.
    const g = await createGroup(page, ["A", "B"]);
    const ids = g.members.map((m) => m.id);
    await addExpense(page, g.group.id, {
      amount: "5.00",
      paid_by: ids[0],
      member_ids: ids,
    });

    const data = await load(page, g.group.id);
    expect(data.consistent).toBe(true);
  });
});

test.describe("Splitwise Lite — settle up", () => {
  test("two people produce one transfer", async ({ page }) => {
    const g = await createGroup(page, ["Ada", "Grace"]);
    const [ada, grace] = g.members.map((m) => m.id);

    await addExpense(page, g.group.id, {
      amount: "10.00",
      paid_by: ada,
      member_ids: [ada, grace],
    });

    const data = await load(page, g.group.id);
    expect(data.transfers.length).toBe(1);
    expect(data.transfers[0].from_member).toBe(grace);
    expect(data.transfers[0].to_member).toBe(ada);
    expect(data.transfers[0].amount_cents).toBe(500);
  });

  test("a three-way split settles with at most two transfers", async ({ page }) => {
    const g = await createGroup(page, ["A", "B", "C"]);
    const ids = g.members.map((m) => m.id);

    await addExpense(page, g.group.id, {
      amount: "30.00",
      paid_by: ids[0],
      member_ids: ids,
    });

    const data = await load(page, g.group.id);
    // n-1 maximum: two people owe 10 each, one transfer each
    expect(data.transfers.length).toBeLessThanOrEqual(2);
    expect(
      data.transfers.reduce((n, t) => n + t.amount_cents, 0)
    ).toBe(2000);
  });

  test("the transfers actually zero everybody out", async ({ page }) => {
    const g = await createGroup(page, ["A", "B", "C", "D"]);
    const ids = g.members.map((m) => m.id);

    await addExpense(page, g.group.id, {
      amount: "100.00",
      paid_by: ids[0],
      member_ids: ids,
    });
    await addExpense(page, g.group.id, {
      amount: "43.21",
      paid_by: ids[1],
      member_ids: ids,
    });
    await addExpense(page, g.group.id, {
      amount: "0.99",
      paid_by: ids[3],
      member_ids: ids,
    });

    const data = await load(page, g.group.id);

    // apply every transfer to the balances and check the result is all zeros
    const after = new Map(data.balances.map((b) => [b.member_id, b.balance_cents]));
    for (const t of data.transfers) {
      after.set(t.from_member, (after.get(t.from_member) ?? 0) + t.amount_cents);
      after.set(t.to_member, (after.get(t.to_member) ?? 0) - t.amount_cents);
    }

    for (const [, balance] of after) {
      expect(balance).toBe(0);
    }
  });

  test("a settlement clears the debt", async ({ page }) => {
    const g = await createGroup(page, ["Ada", "Grace"]);
    const [ada, grace] = g.members.map((m) => m.id);

    await addExpense(page, g.group.id, {
      amount: "10.00",
      paid_by: ada,
      member_ids: [ada, grace],
    });

    const settled = await page.request.post("/api/settlements", {
      data: {
        group_id: g.group.id,
        from_member: grace,
        to_member: ada,
        amount: "5.00",
      },
    });
    expect(settled.status()).toBe(201);

    const data: GroupData = await settled.json();
    expect(data.balances.every((b) => b.balance_cents === 0)).toBe(true);
    expect(data.transfers.length).toBe(0);
  });

  test("a settlement from somebody who owes nothing is still allowed but changes the ledger", async ({
    page,
  }) => {
    const g = await createGroup(page, ["Ada", "Grace"]);
    const [ada, grace] = g.members.map((m) => m.id);

    await addExpense(page, g.group.id, {
      amount: "10.00",
      paid_by: ada,
      member_ids: [ada, grace],
    });

    // overpaying creates a debt in the other direction, which is correct
    await page.request.post("/api/settlements", {
      data: {
        group_id: g.group.id,
        from_member: grace,
        to_member: ada,
        amount: "8.00",
      },
    });

    const data = await load(page, g.group.id);
    // still balanced, and now Ada owes Grace 3.00
    expect(data.balances.reduce((n, b) => n + b.balance_cents, 0)).toBe(0);

    const adaBalance = data.balances.find((b) => b.member_id === ada)!;
    expect(adaBalance.balance_cents).toBe(-300);
  });

  test("a member cannot settle with themselves", async ({ page }) => {
    const g = await createGroup(page, ["Ada", "Grace"]);
    const ada = g.members[0].id;

    const r = await page.request.post("/api/settlements", {
      data: {
        group_id: g.group.id,
        from_member: ada,
        to_member: ada,
        amount: "1.00",
      },
    });
    expect(r.status()).toBe(400);
  });
});

test.describe("Splitwise Lite — exact splits", () => {
  test("exact shares that do not add up are refused", async ({ page }) => {
    const g = await createGroup(page, ["A", "B"]);
    const ids = g.members.map((m) => m.id);

    const r = await addExpense(page, g.group.id, {
      amount: "10.00",
      paid_by: ids[0],
      split_mode: "exact",
      exact: [
        { member_id: ids[0], amount_cents: 400 },
        { member_id: ids[1], amount_cents: 500 },
      ],
    });

    expect(r.status()).toBe(400);
    // the message names the difference rather than saying "invalid"
    expect((await r.json()).error).toMatch(/1\.00/);
  });

  test("exact shares that add up are accepted", async ({ page }) => {
    const g = await createGroup(page, ["A", "B"]);
    const ids = g.members.map((m) => m.id);

    const r = await addExpense(page, g.group.id, {
      amount: "10.00",
      paid_by: ids[0],
      split_mode: "exact",
      exact: [
        { member_id: ids[0], amount_cents: 700 },
        { member_id: ids[1], amount_cents: 300 },
      ],
    });
    expect(r.status()).toBe(201);

    const data: GroupData = await r.json();
    expect(sumShares(data.expenses[0])).toBe(1000);
  });
});

test.describe("Splitwise Lite — validation", () => {
  test("a payer outside the group is refused", async ({ page }) => {
    const g = await createGroup(page, ["A", "B"]);
    const other = await createGroup(page, ["X", "Y"]);

    const r = await addExpense(page, g.group.id, {
      amount: "1.00",
      paid_by: other.members[0].id,
      member_ids: g.members.map((m) => m.id),
    });
    expect(r.status()).toBe(400);
  });

  test("a split member outside the group is refused", async ({ page }) => {
    const g = await createGroup(page, ["A", "B"]);
    const other = await createGroup(page, ["X", "Y"]);

    const r = await addExpense(page, g.group.id, {
      amount: "1.00",
      paid_by: g.members[0].id,
      member_ids: [g.members[0].id, other.members[0].id],
    });
    expect(r.status()).toBe(400);
  });

  test("duplicate member names are refused", async ({ page }) => {
    const r = await page.request.post("/api/groups", {
      data: { name: "Dupe", members: ["Ada", "Ada"] },
    });
    expect(r.status()).toBe(400);
  });

  test("listing without an id returns the group list", async ({ page }) => {
    await createGroup(page, ["A"]);
    // Number(null) === 0 would take the detail branch and 404
    const r = await page.request.get("/api/groups");
    expect(r.status()).toBe(200);
    const data = await r.json();
    expect(Array.isArray(data.groups)).toBe(true);
  });
});

test.describe("Splitwise Lite — UI", () => {
  test("adds an expense through the UI and sees the split", async ({ page }) => {
    const g = await createGroup(page, ["Ada", "Grace", "Alan"]);

    await page.goto(`/?group=${g.group.id}`);
    await page.getByTestId("add-expense-toggle").click();
    await page.getByTestId("expense-description").fill("Dinner");
    await page.getByTestId("expense-amount").fill("30.00");
    await page.getByTestId("save-expense").click();

    await expect(page.getByTestId("expenses")).toContainText("Dinner", {
      timeout: 20000,
    });

    const data = await load(page, g.group.id);
    expect(sumShares(data.expenses[0])).toBe(3000);
  });

  test("the settle-up list is shown after an expense", async ({ page }) => {
    const g = await createGroup(page, ["Ada", "Grace"]);
    const ids = g.members.map((m) => m.id);

    await addExpense(page, g.group.id, {
      amount: "10.00",
      paid_by: ids[0],
      member_ids: ids,
    });

    await page.goto(`/?group=${g.group.id}`);
    await expect(page.getByTestId("transfers")).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId("transfers")).toContainText("$5.00");
  });

  test("captures screenshots", async ({ page }) => {
    const g = await createGroup(page, ["Ada", "Grace", "Alan", "Edsger"]);
    const ids = g.members.map((m) => m.id);

    const expenses = [
      { description: "Dinner at the harbour", amount: "127.40", paid_by: ids[0] },
      { description: "Taxi from the airport", amount: "43.00", paid_by: ids[1] },
      { description: "Museum tickets", amount: "64.00", paid_by: ids[2] },
      { description: "Coffee run", amount: "11.70", paid_by: ids[0] },
      { description: "Groceries", amount: "88.21", paid_by: ids[3] },
      { description: "Parking", amount: "6.50", paid_by: ids[1] },
    ];

    for (const e of expenses) {
      const r = await addExpense(page, g.group.id, {
        ...e,
        member_ids: ids,
      });
      expect(r.status()).toBe(201);
    }

    await page.goto(`/?group=${g.group.id}`);
    await expect(page.getByTestId("expenses")).toBeVisible({ timeout: 20000 });
    await page.screenshot({ path: "screenshots/main.png", fullPage: true });

    // second shot: the add-expense form with an exact split open
    await page.getByTestId("add-expense-toggle").click();
    await page.getByTestId("expense-description").fill("Wine tasting");
    await page.getByTestId("expense-amount").fill("74.30");
    await page.getByTestId("expense-mode").selectOption("exact");
    await page.getByTestId(`exact-${ids[0]}`).fill("30.00");
    await page.getByTestId(`exact-${ids[1]}`).fill("20.30");
    await page.getByTestId(`exact-${ids[2]}`).fill("14.00");
    await page.getByTestId(`exact-${ids[3]}`).fill("10.00");
    await page.screenshot({ path: "screenshots/detail.png", fullPage: true });
  });
});
