let denoms = [
  ["$2", 200],
  ["$1", 100],
  ["50¢", 50],
  ["25¢", 25],
  ["5¢", 5],
  ["1¢", 1],
];

function sortDenoms() {
  denoms.sort((a, b) => b[1] - a[1]);
}

function getCoins(amt) {
  let cents = Math.round(amt * 100);
  const result = {};
  for (const [name, value] of denoms) {
    // for each denom
    if (value > 0 && cents >= value) {
      // make sure we still got cash for this denom
      result[name] = Math.floor(cents / value);
      cents %= value; // update left duh
    }
  }

  return result;
}

const maxEmojisPerLine = 128;

document.addEventListener("DOMContentLoaded", function () {
  const inputElem = document.getElementById("input");
  const container = document.getElementById("container");
  const delimsElem = document.getElementById("delims");

  // a row per coin, drawn again when one comes or goes. a row holds its own coin and not a place in the list, which moves
  // when one is deleted. typing only changes the order it shows in, so the box being typed in is never replaced
  const place = cents => 1e9 - cents; // the css order, biggest first and all of it under the title
  function updateDisplay() {
    sortDenoms();
    delimsElem.querySelectorAll(".line, #addValue").forEach(elem => elem.remove());

    for (const denom of denoms) {
      const lineDiv = document.createElement("div");
      lineDiv.className = "line";
      lineDiv.style.order = place(denom[1]);

      const input2 = document.createElement("input");
      input2.className = "changeValue";
      input2.type = "number";
      input2.min = "0";
      input2.max = "2000";
      input2.step = "0.01";
      input2.value = denom[1] / 100;
      input2.placeholder = "???";
      input2.setAttribute("aria-label", "coin or bill, in dollars");
      input2.addEventListener("input", () => {
        const cents = Math.round(parseFloat(input2.value) * 100);
        if (!(cents > 0)) return;
        denom[0] = cents >= 100 ? "$" + cents / 100 : cents + "¢";
        denom[1] = cents;
        lineDiv.style.order = place(cents);
        sortDenoms();
      });

      const deleteButton = document.createElement("button");
      deleteButton.textContent = "X";
      deleteButton.className = "deleteButton";
      deleteButton.addEventListener("click", () => {
        denoms = denoms.filter(d => d !== denom);
        updateDisplay();
      });

      lineDiv.append(input2, deleteButton);
      delimsElem.appendChild(lineDiv);
    }

    const addValueDiv = document.createElement("div");
    addValueDiv.id = "addValue";
    addValueDiv.textContent = "+";
    addValueDiv.style.order = place(-1);
    addValueDiv.addEventListener("click", () => {
      denoms.push(["?", 0]);
      updateDisplay();
    });
    delimsElem.appendChild(addValueDiv);
  }

  updateDisplay();
  
  inputElem.addEventListener("input", function () {
    const initInputVal = inputElem.value;
    const rounded = Math.round(initInputVal * 100) / 100;
    if (initInputVal != rounded) {
      inputElem.value = rounded;
    }
    if (initInputVal < 0) {
      inputElem.value = 0.01;
    }

    const amt = parseFloat(inputElem.value);
    const coins = getCoins(amt);

    // clear
    const existingLines = container.getElementsByClassName("line");
    while (existingLines.length > 0) {
      existingLines[0].parentNode.removeChild(existingLines[0]);
    }

    Object.entries(coins).forEach(([name, count]) => {
      console.log(`${name}: ${count}`);
      const lineDiv = document.createElement("div");
      lineDiv.className = "line";

      const label = document.createElement("label");
      label.innerHTML = `${name} <span style="font-size: 0.8em; color: grey;">(${count})</span>: `;

      let extra = 0;
      if (count > maxEmojisPerLine) {
        extra = count - maxEmojisPerLine;
        count = maxEmojisPerLine;
      }
      for (let i = 0; i < count; ++i) {
        label.innerHTML += "O ";
      }
      if (extra > 0) {
        label.innerHTML += `<span style="font-size: 0.8em; color: grey;">+${extra}</span>`;
      }

      lineDiv.appendChild(label);
      container.appendChild(lineDiv);
    });
  });
  
});
